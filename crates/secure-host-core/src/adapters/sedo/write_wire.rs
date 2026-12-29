//! Closed XML boundary for official Sedo `DomainInsert`, `DomainEdit`, and `DomainDelete` responses.
use quick_xml::{Reader, events::Event};
use serde::Deserialize;

pub(super) const MAX_WRITE_BYTES: usize = 256 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum WriteError {
    CredentialsRequired,
    Forbidden,
    Unavailable,
    ProviderFault,
    ItemRejected,
    Malformed,
}

type Result<T> = std::result::Result<T, WriteError>;

const INVALID: WriteError = WriteError::Malformed;
const ALLOWED_ITEM_TYPES: &[&str] = &[
    "tns:DomainInsertResponse",
    "tns:DomainInsertResponse[]",
    "tns:DomainEditResponse",
    "tns:DomainEditResponse[]",
    "tns:DomainDeleteResponse",
    "tns:DomainDeleteResponse[]",
    "xsd:struct",
    "SOAP-ENC:Struct",
];

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WriteText {
    #[serde(rename = "@type", default)]
    kind: Option<String>,
    #[serde(rename = "$text", default)]
    value: String,
}

impl WriteText {
    fn into_text(self, limit: usize) -> Result<String> {
        if self
            .kind
            .as_deref()
            .is_some_and(|kind| kind != "xsd:string")
            || self.value.len() > limit
            || self.value.chars().any(char::is_control)
        {
            return Err(INVALID);
        }
        Ok(self.value)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ListDocument {
    #[serde(rename = "@ver", default)]
    version: Option<String>,
    #[serde(rename = "@xmlns", default)]
    xmlns: Option<String>,
    #[serde(rename = "item", default)]
    entries: Vec<WriteItem>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WriteItem {
    #[serde(rename = "@type", default)]
    kind: Option<String>,
    domain: WriteText,
    status: WriteText,
    message: WriteText,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FaultDocument {
    #[serde(rename = "@ver", default)]
    version: Option<String>,
    faultcode: WriteText,
    faultstring: WriteText,
}

#[derive(Clone, Copy)]
enum Envelope {
    List,
    Fault,
}

fn validate_envelope(bytes: &[u8]) -> Result<Envelope> {
    if bytes.is_empty() || bytes.len() > MAX_WRITE_BYTES {
        return Err(INVALID);
    }
    let mut reader = Reader::from_reader(bytes);
    let mut envelope = None;
    let mut depth = 0u8;
    let mut declaration_seen = false;
    loop {
        let event = reader.read_event().map_err(|_| INVALID)?;
        match event {
            Event::Start(ref tag) | Event::Empty(ref tag) => {
                if depth == 0 {
                    if envelope.is_some() {
                        return Err(INVALID);
                    }
                    envelope = Some(match tag.name().as_ref() {
                        "SEDOLIST" => Envelope::List,
                        "SEDOFAULT" => Envelope::Fault,
                        _ => return Err(INVALID),
                    });
                }
                if matches!(event, Event::Start(_)) {
                    depth += 1;
                    if depth > 8 {
                        return Err(INVALID);
                    }
                }
            }
            Event::End(_) => depth = depth.checked_sub(1).ok_or(INVALID)?,
            Event::Decl(declaration) if envelope.is_none() && !declaration_seen => {
                declaration_seen = true;
                if declaration.version().map_err(|_| INVALID)?.as_ref() != "1.0"
                    || declaration
                        .encoding()
                        .transpose()
                        .map_err(|_| INVALID)?
                        .is_some_and(|value| !value.eq_ignore_ascii_case("UTF-8"))
                {
                    return Err(INVALID);
                }
            }
            Event::Text(text)
                if depth > 0 || text.as_ref().bytes().all(|byte| byte.is_ascii_whitespace()) => {}
            Event::GeneralRef(reference)
                if depth > 0
                    && matches!(reference.as_ref(), "amp" | "lt" | "gt" | "quot" | "apos") => {}
            Event::Eof if depth == 0 => return envelope.ok_or(INVALID),
            _ => return Err(INVALID),
        }
    }
}

fn map_fault_code(code: &str) -> Result<WriteError> {
    if !code.strip_prefix('E').is_some_and(|suffix| {
        !suffix.is_empty() && suffix.len() <= 5 && suffix.bytes().all(|b| b.is_ascii_digit())
    }) {
        return Err(INVALID);
    }
    Ok(match code {
        "E1" | "E2" | "E3" | "E4" | "E5" | "E6" | "E7" | "E8" | "E9" => {
            WriteError::CredentialsRequired
        }
        "E10" | "E12" => WriteError::Forbidden,
        "E11" | "E17" => WriteError::Unavailable,
        _ => WriteError::ProviderFault,
    })
}

pub(super) fn parse_write_receipt(bytes: &[u8], expected_domain: &str) -> Result<()> {
    let envelope = validate_envelope(bytes)?;
    let text = std::str::from_utf8(bytes).map_err(|_| INVALID)?;
    match envelope {
        Envelope::Fault => {
            let fault: FaultDocument = quick_xml::de::from_str(text).map_err(|_| INVALID)?;
            if fault
                .version
                .as_deref()
                .is_some_and(|version| version != "1.0")
            {
                return Err(INVALID);
            }
            fault.faultstring.into_text(4096)?;
            let code = fault.faultcode.into_text(6)?;
            Err(map_fault_code(&code)?)
        }
        Envelope::List => {
            let doc: ListDocument = quick_xml::de::from_str(text).map_err(|_| INVALID)?;
            if doc
                .version
                .as_deref()
                .is_some_and(|version| version != "1.0")
                || doc.xmlns.as_deref().is_some_and(|ns| {
                    ns.len() > 128
                        || !ns.starts_with("https://api.sedo.com/")
                        || ns.chars().any(char::is_control)
                })
                || doc.entries.len() != 1
            {
                return Err(INVALID);
            }
            let item = doc.entries.into_iter().next().ok_or(INVALID)?;
            if item
                .kind
                .as_deref()
                .is_some_and(|kind| !ALLOWED_ITEM_TYPES.contains(&kind))
            {
                return Err(INVALID);
            }
            let domain = item.domain.into_text(253)?;
            if domain != expected_domain {
                return Err(INVALID);
            }
            let status = item.status.into_text(16)?;
            let _message = item.message.into_text(4096)?;
            if matches!(status.as_str(), "Ok" | "ok") {
                return Ok(());
            }
            Err(match map_fault_code(&status)? {
                WriteError::ProviderFault => WriteError::ItemRejected,
                other => other,
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_ok_single_item_with_or_without_typed_attributes_and_xmlns() {
        for xml in [
            r#"<?xml version="1.0" encoding="UTF-8"?><SEDOLIST ver="1.0"><item><domain type="xsd:string">example.com</domain><status type="xsd:string">Ok</status><message type="xsd:string"></message></item></SEDOLIST>"#,
            r#"<?xml version="1.0" encoding="UTF-8"?><SEDOLIST xmlns="https://api.sedo.com/api/v1/" ver="1.0"><item><domain>example.com</domain><status>Ok</status><message/></item></SEDOLIST>"#,
            r#"<?xml version="1.0" encoding="UTF-8"?><SEDOLIST xmlns="https://api.sedo.com/api/v1/"><item type="tns:DomainInsertResponse[]"><domain type="xsd:string">example.com</domain><status type="xsd:string">ok</status><message type="xsd:string">Domain inserted</message></item></SEDOLIST>"#,
            r#"<SEDOLIST><item type="tns:DomainEditResponse[]"><domain>example.com</domain><status>ok</status><message>Updated</message></item></SEDOLIST>"#,
            r#"<SEDOLIST ver="1.0"><item type="tns:DomainDeleteResponse[]"><domain>example.com</domain><status>ok</status><message/></item></SEDOLIST>"#,
            r#"<SEDOLIST ver="1.0"><item type="SOAP-ENC:Struct"><domain>example.com</domain><status>Ok</status><message>ok</message></item></SEDOLIST>"#,
        ] {
            assert_eq!(parse_write_receipt(xml.as_bytes(), "example.com"), Ok(()));
        }
    }

    #[test]
    fn classifies_faults_and_rejects_mismatched_extra_or_malformed_xml() {
        let auth_fault = br#"<?xml version="1.0" encoding="UTF-8"?><SEDOFAULT ver="1.0"><faultcode type="xsd:string">E2</faultcode><faultstring type="xsd:string">Bad pass</faultstring></SEDOFAULT>"#;
        assert_eq!(
            parse_write_receipt(auth_fault, "example.com"),
            Err(WriteError::CredentialsRequired)
        );
        let top_fault = br"<SEDOFAULT><faultcode>E200</faultcode><faultstring>Backend fault</faultstring></SEDOFAULT>";
        assert_eq!(
            parse_write_receipt(top_fault, "example.com"),
            Err(WriteError::ProviderFault)
        );
        let item_fault = br#"<SEDOLIST ver="1.0"><item type="tns:DomainInsertResponse[]"><domain>example.com</domain><status>E201</status><message>Belongs to another user</message></item></SEDOLIST>"#;
        assert_eq!(
            parse_write_receipt(item_fault, "example.com"),
            Err(WriteError::ItemRejected)
        );
        let item_unavailable = br#"<SEDOLIST ver="1.0"><item><domain>example.com</domain><status>E11</status><message>Rate limit</message></item></SEDOLIST>"#;
        assert_eq!(
            parse_write_receipt(item_unavailable, "example.com"),
            Err(WriteError::Unavailable)
        );
        let item_creds = br#"<SEDOLIST ver="1.0"><item><domain>example.com</domain><status>E2</status><message>Auth error</message></item></SEDOLIST>"#;
        assert_eq!(
            parse_write_receipt(item_creds, "example.com"),
            Err(WriteError::CredentialsRequired)
        );
        let too_long = "x".repeat(4097);
        let long_message = format!(
            r#"<SEDOLIST ver="1.0"><item><domain>example.com</domain><status>ok</status><message>{too_long}</message></item></SEDOLIST>"#
        );
        let control_message = "<SEDOLIST ver=\"1.0\"><item><domain>example.com</domain><status>ok</status><message>bad\x07msg</message></item></SEDOLIST>";
        for bad in [
            r#"<SEDOLIST ver="1.0"><item><domain>other.com</domain><status>Ok</status><message/></item></SEDOLIST>"#,
            r#"<SEDOLIST ver="2.0"><item><domain>example.com</domain><status>Ok</status><message/></item></SEDOLIST>"#,
            r#"<SEDOFAULT ver="2.0"><faultcode>E200</faultcode><faultstring>Bad ver</faultstring></SEDOFAULT>"#,
            r#"<SEDOLIST ver="1.0"><item type="tns:Bogus"><domain>example.com</domain><status>ok</status><message/></item></SEDOLIST>"#,
            r#"<SEDOLIST ver="1.0"><item extra="1"><domain>example.com</domain><status>ok</status><message/></item></SEDOLIST>"#,
            &long_message,
            control_message,
            r#"<SEDOLIST ver="1.0"></SEDOLIST>"#,
            r#"<SEDOLIST ver="1.0"><item><domain>example.com</domain><status>Ok</status><message/></item><item><domain>second.com</domain><status>Ok</status><message/></item></SEDOLIST>"#,
            r#"<SEDOLIST ver="1.0"><item><domain>example.com</domain><status>Unknown</status><message/></item></SEDOLIST>"#,
            r#"<!DOCTYPE SEDOLIST><SEDOLIST ver="1.0"><item><domain>example.com</domain><status>Ok</status><message/></item></SEDOLIST>"#,
        ] {
            assert_eq!(
                parse_write_receipt(bad.as_bytes(), "example.com"),
                Err(INVALID),
                "{bad}"
            );
        }
    }
}
