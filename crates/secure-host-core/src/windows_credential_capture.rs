//! Fixed Native Windows password dialogs. No script host, IPC secret, or caller-selected UI.

use std::cell::RefCell;
use std::rc::Rc;
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, Ordering},
    mpsc,
};
use std::time::{Duration, Instant};
use winsafe::{co, gui, prelude::*};
use zeroize::Zeroizing;

static CAPTURE: Mutex<()> = Mutex::new(());
const MAX_CHARACTERS: usize = 512;
const INPUT_TIMEOUT: Duration = Duration::from_secs(300);
const LOCAL_CUSTODY_NOTE: &str =
    "Stored only in local credential custody. Never sent to GoodDealer Cloud.";

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Purpose {
    Cloudflare,
    Afternic,
    Spaceship,
    Aliyun,
    Atom,
    Sedo,
    GoDaddy,
    Porkbun,
    Namecheap,
    Ename,
    TwentyTwoCn,
}
impl Purpose {
    const fn dialog_spec(self) -> (&'static str, &'static [(&'static str, bool)]) {
        match self {
            Self::Cloudflare => (
                "Connect Cloudflare - GoodDealer",
                &[
                    ("Cloudflare Account ID", true),
                    ("Cloudflare API token", true),
                ],
            ),
            Self::Afternic => (
                "Connect Afternic - GoodDealer",
                &[("API key", true), ("API secret", true)],
            ),
            Self::Spaceship => (
                "Connect Spaceship - GoodDealer",
                &[("Spaceship API key", true), ("Spaceship API secret", true)],
            ),
            Self::Aliyun => (
                "Connect Alibaba Cloud - GoodDealer",
                &[
                    ("Alibaba Cloud AccessKey ID", true),
                    ("Alibaba Cloud AccessKey secret", true),
                ],
            ),
            Self::Atom => (
                "Connect Atom - GoodDealer",
                &[
                    ("Atom seller user ID", true),
                    ("Atom Seller API token", true),
                ],
            ),
            Self::Sedo => (
                "Connect Sedo - GoodDealer",
                &[
                    ("Sedo partner ID", true),
                    ("Sedo username", true),
                    ("Sedo sign key", true),
                    ("Sedo password", true),
                ],
            ),
            Self::Porkbun => (
                "Connect Porkbun - GoodDealer",
                &[("Porkbun API key", true), ("Porkbun Secret API key", true)],
            ),
            Self::GoDaddy => (
                "Connect GoDaddy Registrar - GoodDealer",
                &[("GoDaddy Personal Access Token", true)],
            ),
            Self::Namecheap => (
                "Connect Namecheap - GoodDealer",
                &[
                    ("Namecheap API username", false),
                    ("Namecheap API key", true),
                    ("Whitelisted Client IPv4", false),
                ],
            ),
            Self::Ename => (
                "Connect eName - GoodDealer",
                &[
                    ("www.ename.net Cookie", true),
                    ("auction.ename.com Cookie", true),
                ],
            ),
            Self::TwentyTwoCn => (
                "Connect 22.cn - GoodDealer",
                &[("i.22.cn Cookie", true)],
            ),
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub(crate) enum CaptureError {
    Unavailable,
    Cancelled,
    Timeout,
    AuthorityStale,
}
struct Captured {
    fields: Vec<Zeroizing<String>>,
}

pub(crate) fn capture(
    purpose: Purpose,
    guard: &mut dyn FnMut() -> bool,
) -> Result<Zeroizing<Vec<u8>>, CaptureError> {
    let _capture = CAPTURE.try_lock().map_err(|_| CaptureError::Unavailable)?;
    if !guard() {
        return Err(CaptureError::AuthorityStale);
    }
    let cancelled = Arc::new(AtomicBool::new(false));
    let ui_cancelled = Arc::clone(&cancelled);
    let (sender, receiver) = mpsc::sync_channel(1);
    let thread = std::thread::Builder::new()
        .name("gooddealer-credential-input".into())
        .spawn(move || {
            let result = run_dialog(purpose, ui_cancelled);
            let _ = sender.send(result);
        })
        .map_err(|_| CaptureError::Unavailable)?;
    let deadline = Instant::now() + INPUT_TIMEOUT;
    let result = loop {
        if !guard() {
            break Err(CaptureError::AuthorityStale);
        }
        if Instant::now() >= deadline {
            break Err(CaptureError::Timeout);
        }
        match receiver.recv_timeout(Duration::from_millis(10)) {
            Ok(result) => break result,
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => break Err(CaptureError::Unavailable),
        }
    };
    cancelled.store(true, Ordering::Release);
    // A fixed Native timer observes cancellation without waiting for user input.
    // Joining destroys every HWND before the authority guard can return.
    thread.join().map_err(|_| CaptureError::Unavailable)?;
    if !guard() {
        return Err(CaptureError::AuthorityStale);
    }
    let captured = result?;
    let limit = field_limit(purpose);
    if captured
        .fields
        .iter()
        .any(|value| !valid_capture_field(value, limit))
    {
        return Err(CaptureError::Cancelled);
    }
    let mut bytes = Zeroizing::new(Vec::new());
    for (index, field) in captured.fields.iter().enumerate() {
        if index > 0 {
            bytes.push(b'\n');
        }
        bytes.extend_from_slice(field.as_bytes());
    }
    Ok(bytes)
}

fn valid_capture_field(value: &str, limit: usize) -> bool {
    (1..=limit).contains(&value.len()) && value.is_ascii() && !value.contains(['\r', '\n'])
}

fn field_limit(purpose: Purpose) -> usize {
    if matches!(purpose, Purpose::Ename | Purpose::TwentyTwoCn) {
        crate::credentials::MAX_COOKIE_BYTES
    } else if purpose == Purpose::GoDaddy {
        crate::credentials::MAX_GODADDY_PAT_BYTES
    } else {
        MAX_CHARACTERS
    }
}

struct Dialog {
    window: gui::WindowMain,
    fields: Vec<gui::Edit>,
    confirm: gui::Button,
    cancel: gui::Button,
}
impl Dialog {
    fn build(purpose: Purpose) -> Self {
        let (title, specs) = purpose.dialog_spec();
        let row_step = 68_i32;
        let note_top = 20 + i32::try_from(specs.len()).expect("fixed field count") * row_step;
        let button_top = note_top + 42;
        let window = gui::WindowMain::new(gui::WindowMainOpts {
            class_name: "GoodDealer.NativeCredentialCapture.V1",
            title,
            size: gui::dpi(420, button_top + 66),
            style: co::WS::CAPTION | co::WS::SYSMENU,
            ..Default::default()
        });
        // Explicit IDs avoid the GUI library's process-global auto-ID allocator.
        let mut fields = Vec::with_capacity(specs.len());
        for (index, &(label, masked)) in specs.iter().enumerate() {
            let row_y = 20 + i32::try_from(index).expect("fixed field count") * row_step;
            let base_id = 101 + u16::try_from(index * 2).expect("fixed field count");
            let _ = gui::Label::new(
                &window,
                gui::LabelOpts {
                    text: label,
                    position: gui::dpi(20, row_y),
                    size: gui::dpi(380, 22),
                    ctrl_id: base_id,
                    ..Default::default()
                },
            );
            let mut style = co::ES::AUTOHSCROLL;
            if masked {
                style |= co::ES::PASSWORD;
            }
            fields.push(gui::Edit::new(
                &window,
                gui::EditOpts {
                    position: gui::dpi(20, row_y + 26),
                    width: gui::dpi_x(380),
                    control_style: style,
                    ctrl_id: base_id + 1,
                    ..Default::default()
                },
            ));
        }
        let _ = gui::Label::new(
            &window,
            gui::LabelOpts {
                text: LOCAL_CUSTODY_NOTE,
                position: gui::dpi(20, note_top),
                size: gui::dpi(380, 32),
                ctrl_id: 199,
                ..Default::default()
            },
        );
        let confirm = gui::Button::new(
            &window,
            gui::ButtonOpts {
                text: "Connect",
                position: gui::dpi(190, button_top),
                width: gui::dpi_x(100),
                height: gui::dpi_y(32),
                ctrl_id: 201,
                ..Default::default()
            },
        );
        let cancel = gui::Button::new(
            &window,
            gui::ButtonOpts {
                text: "Cancel",
                position: gui::dpi(300, button_top),
                width: gui::dpi_x(100),
                height: gui::dpi_y(32),
                ctrl_id: 202,
                ..Default::default()
            },
        );
        Self {
            window,
            fields,
            confirm,
            cancel,
        }
    }
}
impl Drop for Dialog {
    fn drop(&mut self) {
        // Also cover message-loop error exits. Normal WM_CLOSE destroys the child controls
        // and clears the library's event closures before run_main returns.
        if self.window.hwnd().IsWindow() {
            for field in &self.fields {
                let _ = field.set_text("");
            }
            let _ = self.window.hwnd().DestroyWindow();
        }
    }
}

fn clear_fields(fields: &[gui::Edit]) {
    for field in fields {
        let _ = field.set_text("");
    }
}

fn run_dialog(purpose: Purpose, cancelled: Arc<AtomicBool>) -> Result<Captured, CaptureError> {
    // No COM/OLE initialization is needed for these ordinary Win32 controls. All library
    // GUI state is serialized by CAPTURE and every HWND remains on this one input thread.
    let ui = Dialog::build(purpose);
    let result = Rc::new(RefCell::new(None));
    let limit = u32::try_from(field_limit(purpose)).expect("fixed credential bound");
    let fields = ui.fields.clone();
    let window = ui.window.clone();
    ui.window.on().wm_create(move |_| {
        for field in &fields {
            field.limit_text(Some(limit));
        }
        window.hwnd().SetTimer(1, 10, None)?;
        Ok(0)
    });
    let fields = ui.fields.clone();
    ui.window.on().wm_destroy(move || {
        // Clear while the child controls still exist; WM_NCDESTROY then releases callbacks.
        clear_fields(&fields);
        Ok(())
    });
    let window = ui.window.clone();
    ui.window.on().wm_timer(1, move || {
        if cancelled.load(Ordering::Acquire) {
            window.close();
        }
        Ok(())
    });
    let fields = ui.fields.clone();
    let window = ui.window.clone();
    let callback_result = Rc::clone(&result);
    ui.confirm.on().bn_clicked(move || {
        // Never return platform error strings or retain non-zeroizing copies of captured text.
        let values = fields
            .iter()
            .map(|field| field.text().map(Zeroizing::new))
            .collect::<std::result::Result<Vec<_>, _>>();
        if let Ok(fields) = values {
            *callback_result.borrow_mut() = Some(Captured { fields });
        }
        clear_fields(&fields);
        window.close();
        Ok(())
    });
    let window = ui.window.clone();
    ui.cancel.on().bn_clicked(move || {
        window.close();
        Ok(())
    });
    ui.window
        .run_main(None)
        .map_err(|_| CaptureError::Unavailable)?;
    let captured = result.borrow_mut().take().ok_or(CaptureError::Cancelled);
    drop(ui);
    captured
}
