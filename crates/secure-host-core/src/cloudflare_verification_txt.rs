//! Fixed Cloudflare operations for adding one ownership verification TXT record.
use super::{
    API_PREFIX, CloudflareCredentialObservationPlan, CloudflareProviderClient,
    CloudflareProviderError, CloudflareProviderGuard, CloudflareProviderObservation,
    CloudflareProviderOperation, CloudflareProviderRecord, CloudflareProviderRequest,
    CloudflareProviderZoneStatus, CloudflareRecordType, CloudflareRegistrarCredential, ORIGIN,
    RawRecord, admit_cloudflare_execution, checked_response, load_observation_credential,
    normalize_fqdn, parse_bounded_json, validate_page, validate_record,
};
use gooddealer_local_storage::{ProviderAdmission, ProviderExecution, ProviderStoredCredentialBinding};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use zeroize::Zeroizing;

/// One bounded verification record within the exact zone admitted by Native.
pub struct CloudflareVerificationTxt {
    zone: String,
    owner: String,
    value: Zeroizing<String>,
}

impl CloudflareVerificationTxt {
    /// Accepts an apex or relative DNS owner and a bounded ASCII challenge.
    ///
    /// # Errors
    /// Rejects invalid values, foreign owners and overlong DNS names.
    pub fn new(
        zone: &str,
        relative_owner: &str,
        value: &str,
    ) -> Result<Self, CloudflareProviderError> {
        let invalid = CloudflareProviderError::InvalidInput;
        if normalize_fqdn(zone).is_none()
            || !(1..=256).contains(&value.len())
            || !value
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b':' | b'/' | b'-'))
        {
            return Err(invalid);
        }
        let owner = if relative_owner == "@" {
            zone.to_owned()
        } else {
            if !relative_owner.split('.').all(valid_relative_label) {
                return Err(invalid);
            }
            let owner = format!("{relative_owner}.{zone}");
            if owner.len() > 253 {
                return Err(invalid);
            }
            owner
        };
        Ok(Self {
            zone: zone.to_owned(),
            owner,
            value: Zeroizing::new(value.to_owned()),
        })
    }

    /// The fully qualified name that can be shown in the DNS preview.
    #[must_use]
    pub fn owner_name(&self) -> &str {
        &self.owner
    }

    /// Binds the exact zone, owner and challenge without exporting the challenge value.
    #[must_use]
    pub fn plan_digest(&self) -> [u8; 32] {
        let mut digest = Sha256::new();
        digest.update(b"GOODDEALER-CLOUDFLARE-VERIFICATION-TXT-V1\0");
        digest.update(self.zone.as_bytes());
        digest.update(b"\0");
        digest.update(self.owner.as_bytes());
        digest.update(b"\0");
        digest.update(self.value.as_bytes());
        digest.finalize().into()
    }

    fn matches_content(&self, content: &str) -> Result<bool, CloudflareProviderError> {
        let content = content.as_bytes();
        let quoted = content.trim_ascii_start();
        if !quoted.starts_with(b"\"") {
            return Ok(content == self.value.as_bytes());
        }
        let mut remaining = quoted;
        let mut expected = self.value.bytes();
        let mut matches = true;
        while !remaining.is_empty() {
            let segment = remaining
                .strip_prefix(b"\"")
                .ok_or(CloudflareProviderError::InvalidResponse)?;
            remaining = read_character_string(segment, &mut |byte| {
                matches &= expected.next() == Some(byte);
            })?
            .trim_ascii_start();
        }
        Ok(matches && expected.len() == 0)
    }

    fn body(&self) -> Result<Zeroizing<Vec<u8>>, CloudflareProviderError> {
        // The approved value is ASCII. Splitting it at a byte boundary preserves the DNS text.
        let first_chunk_end = self.value.len().min(255);
        let (first, remainder) = self.value.split_at(first_chunk_end);
        let content = Zeroizing::new(if remainder.is_empty() {
            format!("\"{first}\"")
        } else {
            format!("\"{first}\" \"{remainder}\"")
        });
        let write = CreateTxt {
            record_type: "TXT",
            name: &self.owner,
            content: content.as_str(),
            ttl: 1,
        };
        serde_json::to_vec(&write)
            .map(Zeroizing::new)
            .map_err(|_| CloudflareProviderError::InvalidInput)
    }
}

pub(super) fn exclude_verification_txt_records(
    zone: &str,
    records: &mut Vec<CloudflareProviderRecord>,
    known_digests: &std::collections::BTreeSet<String>,
) {
    if known_digests.is_empty() {
        return;
    }
    records.retain(|record| {
        if record.record_type != CloudflareRecordType::TXT {
            return true;
        }
        configuration_digest(zone, &record.name, &record.content)
            .is_none_or(|digest| !known_digests.contains(&digest))
    });
}

impl CloudflareProviderObservation {
    /// Drops saved verification values before an ordinary DNS observation crosses the Native boundary.
    pub fn exclude_verification_txt(&mut self, known_digests: &std::collections::BTreeSet<String>) {
        exclude_verification_txt_records(&self.zone.name, &mut self.records, known_digests);
    }
}

fn validate_digest_target(
    zone: &str,
    owner: &str,
    digest: &str,
) -> Result<(), CloudflareProviderError> {
    let relative = if zone == owner {
        "@"
    } else {
        owner
            .strip_suffix(zone)
            .and_then(|prefix| prefix.strip_suffix('.'))
            .ok_or(CloudflareProviderError::InvalidInput)?
    };
    CloudflareVerificationTxt::new(zone, relative, "scope")?;
    if digest.len() != 64
        || !digest
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    {
        return Err(CloudflareProviderError::InvalidInput);
    }
    Ok(())
}

fn configuration_digest(zone: &str, owner: &str, content: &str) -> Option<String> {
    let relative = if owner == zone {
        "@"
    } else {
        owner.strip_suffix(zone)?.strip_suffix('.')?
    };
    let mut decoded = Zeroizing::new(Vec::with_capacity(256));
    let mut text = content.as_bytes().trim_ascii_start();
    if text.starts_with(b"\"") {
        while !text.is_empty() {
            text = read_character_string(text.strip_prefix(b"\"")?, |byte| {
                if decoded.len() < 257 {
                    decoded.push(byte);
                }
            })
            .ok()?
            .trim_ascii_start();
        }
    } else {
        if content.len() > 256 {
            return None;
        }
        decoded.extend_from_slice(content.as_bytes());
    }
    let value = std::str::from_utf8(&decoded).ok()?;
    let verified = CloudflareVerificationTxt::new(zone, relative, value).ok()?;
    let digest = verified.plan_digest();
    Some(
        digest
            .iter()
            .fold(String::with_capacity(64), |mut output, byte| {
                use std::fmt::Write as _;
                write!(&mut output, "{byte:02x}").expect("writing into String");
                output
            }),
    )
}

fn valid_relative_label(label: &str) -> bool {
    (1..=63).contains(&label.len())
        && !label.starts_with('-')
        && !label.ends_with('-')
        && label.bytes().all(|byte| {
            byte.is_ascii_lowercase() || byte.is_ascii_digit() || matches!(byte, b'-' | b'_')
        })
}

fn read_character_string(
    mut input: &[u8],
    mut accept: impl FnMut(u8),
) -> Result<&[u8], CloudflareProviderError> {
    let invalid = CloudflareProviderError::InvalidResponse;
    for length in 0..=255 {
        let (&byte, remainder) = input.split_first().ok_or(invalid)?;
        if byte == b'"' {
            return Ok(remainder);
        }
        if length == 255 {
            return Err(invalid);
        }
        let (value, remainder) = if byte == b'\\' {
            read_txt_escape(remainder)?
        } else {
            (byte, remainder)
        };
        accept(value);
        input = remainder;
    }
    Err(invalid)
}

fn read_txt_escape(input: &[u8]) -> Result<(u8, &[u8]), CloudflareProviderError> {
    let invalid = CloudflareProviderError::InvalidResponse;
    let (&first, rest) = input.split_first().ok_or(invalid)?;
    if !first.is_ascii_digit() {
        return Ok((first, rest));
    }
    let (digits, remainder) = input.split_at_checked(3).ok_or(invalid)?;
    if !digits.iter().all(u8::is_ascii_digit) {
        return Err(invalid);
    }
    let value = digits
        .iter()
        .fold(0_u16, |value, digit| value * 10 + u16::from(digit - b'0'));
    Ok((u8::try_from(value).map_err(|_| invalid)?, remainder))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CloudflareVerificationTxtPresence {
    Present,
    Absent,
    DelegationMismatch,
}

#[derive(Serialize)]
struct CreateTxt<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    name: &'a str,
    content: &'a str,
    ttl: u32,
}

#[derive(serde::Deserialize)]
struct CreateTxtReceipt {
    success: bool,
    result: RawRecord,
    #[serde(default)]
    errors: Vec<serde_json::Value>,
    #[serde(default)]
    messages: Vec<serde_json::Value>,
}

enum VerificationMatch<'a> {
    Record(&'a CloudflareVerificationTxt),
    Digest {
        zone: &'a str,
        owner: &'a str,
        digest: &'a str,
    },
}

impl VerificationMatch<'_> {
    fn location(&self) -> (&str, &str) {
        match self {
            Self::Record(record) => (&record.zone, &record.owner),
            Self::Digest { zone, owner, .. } => (zone, owner),
        }
    }
    fn matches(&self, content: &str) -> Result<bool, CloudflareProviderError> {
        match self {
            Self::Record(record) => record.matches_content(content),
            Self::Digest {
                zone,
                owner,
                digest,
            } => Ok(configuration_digest(zone, owner, content).as_deref() == Some(*digest)),
        }
    }
}

impl CloudflareProviderClient {
    /// Reads the exact verification record from the credential's current zone.
    ///
    /// # Errors
    /// Refuses stale authority, a different or inactive zone, and incomplete or invalid results.
    /// A read of the Cloudflare configuration alone does not establish DNS propagation.
    pub async fn read_verification_txt_guarded(
        &mut self,
        plan: &(impl CloudflareCredentialObservationPlan + ?Sized),
        admission: &ProviderAdmission,
        expected_binding: Option<&ProviderStoredCredentialBinding>,
        record: &CloudflareVerificationTxt,
        delegation: &CloudflareVerificationDelegation,
        guard: &mut CloudflareProviderGuard<'_>,
    ) -> Result<CloudflareVerificationTxtPresence, CloudflareProviderError> {
        admit_cloudflare_execution(admission, ProviderExecution::DnsObserve, expected_binding)?;
        self.read_verification_match_guarded(
            plan,
            admission,
            expected_binding,
            VerificationMatch::Record(record),
            delegation,
            guard,
        )
        .await
    }

    /// Reads the previously claimed TXT by its saved digest, including after `SellerHub` changes the challenge.
    ///
    /// # Errors
    /// Rejects stale authority, invalid targets and incomplete DNS responses.
    #[expect(
        clippy::too_many_arguments,
        reason = "ProviderAdmission and expected credential binding travel explicitly with each Cloudflare verification request"
    )]
    pub async fn read_verification_digest_guarded(
        &mut self,
        plan: &(impl CloudflareCredentialObservationPlan + ?Sized),
        admission: &ProviderAdmission,
        expected_binding: Option<&ProviderStoredCredentialBinding>,
        zone: &str,
        owner: &str,
        digest: &str,
        delegation: &CloudflareVerificationDelegation,
        guard: &mut CloudflareProviderGuard<'_>,
    ) -> Result<CloudflareVerificationTxtPresence, CloudflareProviderError> {
        admit_cloudflare_execution(admission, ProviderExecution::DnsObserve, expected_binding)?;
        validate_digest_target(zone, owner, digest)?;
        self.read_verification_match_guarded(
            plan,
            admission,
            expected_binding,
            VerificationMatch::Digest {
                zone,
                owner,
                digest,
            },
            delegation,
            guard,
        )
        .await
    }

    /// Reads the exact verification record from a Zone owned by the unified Cloudflare account.
    ///
    /// # Errors
    /// Refuses stale authority, mismatched account/zone digests, inactive zones, or invalid results.
    #[expect(
        clippy::too_many_arguments,
        reason = "unified account verification binds credential, admission, account/zone digests, record, and guard explicitly"
    )]
    pub async fn read_account_verification_txt_guarded(
        &mut self,
        credential: &CloudflareRegistrarCredential,
        admission: &ProviderAdmission,
        expected_binding: Option<&ProviderStoredCredentialBinding>,
        connection_digest: &str,
        expected_account_digest: &str,
        expected_zone_digest: &str,
        record: &CloudflareVerificationTxt,
        delegation: &CloudflareVerificationDelegation,
        guard: &mut CloudflareProviderGuard<'_>,
    ) -> Result<CloudflareVerificationTxtPresence, CloudflareProviderError> {
        admit_cloudflare_execution(admission, ProviderExecution::DnsObserve, expected_binding)?;
        self.read_account_verification_match_guarded(
            credential,
            admission,
            expected_binding,
            connection_digest,
            expected_account_digest,
            expected_zone_digest,
            VerificationMatch::Record(record),
            delegation,
            guard,
        )
        .await
    }

    /// Reads the previously claimed TXT by digest from a Zone owned by the unified Cloudflare account.
    ///
    /// # Errors
    /// Refuses stale authority, mismatched account/zone digests, invalid targets, or incomplete DNS reads.
    #[expect(
        clippy::too_many_arguments,
        reason = "unified account verification binds credential, admission, account/zone digests, target digest, and guard explicitly"
    )]
    pub async fn read_account_verification_digest_guarded(
        &mut self,
        credential: &CloudflareRegistrarCredential,
        admission: &ProviderAdmission,
        expected_binding: Option<&ProviderStoredCredentialBinding>,
        connection_digest: &str,
        expected_account_digest: &str,
        expected_zone_digest: &str,
        zone: &str,
        owner: &str,
        digest: &str,
        delegation: &CloudflareVerificationDelegation,
        guard: &mut CloudflareProviderGuard<'_>,
    ) -> Result<CloudflareVerificationTxtPresence, CloudflareProviderError> {
        admit_cloudflare_execution(admission, ProviderExecution::DnsObserve, expected_binding)?;
        validate_digest_target(zone, owner, digest)?;
        self.read_account_verification_match_guarded(
            credential,
            admission,
            expected_binding,
            connection_digest,
            expected_account_digest,
            expected_zone_digest,
            VerificationMatch::Digest {
                zone,
                owner,
                digest,
            },
            delegation,
            guard,
        )
        .await
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "unified account verification resolves the bounded Zone before listing TXT records"
    )]
    async fn read_account_verification_match_guarded(
        &mut self,
        credential: &CloudflareRegistrarCredential,
        admission: &ProviderAdmission,
        expected_binding: Option<&ProviderStoredCredentialBinding>,
        connection_digest: &str,
        expected_account_digest: &str,
        expected_zone_digest: &str,
        target: VerificationMatch<'_>,
        delegation: &CloudflareVerificationDelegation,
        guard: &mut CloudflareProviderGuard<'_>,
    ) -> Result<CloudflareVerificationTxtPresence, CloudflareProviderError> {
        let (zone_name, _) = target.location();
        let zone = self
            .resolve_account_verification_zone(
                credential,
                ProviderExecution::DnsObserve,
                admission,
                expected_binding,
                connection_digest,
                expected_account_digest,
                expected_zone_digest,
                zone_name,
                guard,
            )
            .await?;
        if delegation.zone != zone_name || delegation.nameservers != zone.authoritative_nameservers
        {
            return Ok(CloudflareVerificationTxtPresence::DelegationMismatch);
        }
        self.read_matching_verification_records(
            &zone.id,
            credential.token(),
            admission,
            expected_binding,
            target,
            guard,
        )
        .await
    }

    async fn read_verification_match_guarded(
        &mut self,
        plan: &(impl CloudflareCredentialObservationPlan + ?Sized),
        admission: &ProviderAdmission,
        expected_binding: Option<&ProviderStoredCredentialBinding>,
        target: VerificationMatch<'_>,
        delegation: &CloudflareVerificationDelegation,
        guard: &mut CloudflareProviderGuard<'_>,
    ) -> Result<CloudflareVerificationTxtPresence, CloudflareProviderError> {
        admit_cloudflare_execution(admission, ProviderExecution::DnsObserve, expected_binding)?;
        let credential = load_observation_credential(plan, guard)?;
        let token = credential
            .token()
            .ok_or(CloudflareProviderError::InvalidInput)?;
        let zone_id = credential.zone_id();
        let (zone_name, _) = target.location();
        let zone = self
            .request_zone(
                zone_id,
                token,
                ProviderExecution::DnsObserve,
                admission,
                expected_binding,
                guard,
            )
            .await?;
        if zone.name != zone_name || zone.status != CloudflareProviderZoneStatus::Active {
            return Err(CloudflareProviderError::InvalidInput);
        }
        if delegation.zone != zone_name || delegation.nameservers != zone.authoritative_nameservers
        {
            return Ok(CloudflareVerificationTxtPresence::DelegationMismatch);
        }
        self.read_matching_verification_records(
            zone_id,
            token,
            admission,
            expected_binding,
            target,
            guard,
        )
        .await
    }

    #[cfg(test)]
    pub(super) async fn read_verification_txt_records(
        &mut self,
        zone_id: &str,
        token: &str,
        admission: &ProviderAdmission,
        expected_binding: Option<&ProviderStoredCredentialBinding>,
        record: &CloudflareVerificationTxt,
        guard: &mut CloudflareProviderGuard<'_>,
    ) -> Result<CloudflareVerificationTxtPresence, CloudflareProviderError> {
        self.read_matching_verification_records(
            zone_id,
            token,
            admission,
            expected_binding,
            VerificationMatch::Record(record),
            guard,
        )
        .await
    }

    async fn read_matching_verification_records(
        &mut self,
        zone_id: &str,
        token: &str,
        admission: &ProviderAdmission,
        expected_binding: Option<&ProviderStoredCredentialBinding>,
        target: VerificationMatch<'_>,
        guard: &mut CloudflareProviderGuard<'_>,
    ) -> Result<CloudflareVerificationTxtPresence, CloudflareProviderError> {
        let (zone, owner) = target.location();
        let mut page = 1;
        let mut total = None;
        let mut ids = HashSet::new();
        let mut present = false;
        loop {
            let envelope = self
                .request_records(
                    zone_id,
                    token,
                    CloudflareRecordType::TXT,
                    page,
                    ProviderExecution::DnsObserve,
                    admission,
                    expected_binding,
                    guard,
                )
                .await?;
            validate_page(&envelope, page, total)?;
            total = Some(envelope.result_info.total_count);
            for raw in envelope.result {
                let observed = validate_record(raw, CloudflareRecordType::TXT, zone)?;
                if !ids.insert(observed.id) {
                    return Err(CloudflareProviderError::InvalidResponse);
                }
                if observed.name == owner {
                    present |= target.matches(&observed.content)?;
                }
            }
            if page >= envelope.result_info.total_pages {
                guard()?;
                return Ok(if present {
                    CloudflareVerificationTxtPresence::Present
                } else {
                    CloudflareVerificationTxtPresence::Absent
                });
            }
            page += 1;
        }
    }

    /// Sends one already claimed verification TXT record to an active Zone owned by the unified
    /// Cloudflare account.
    ///
    /// # Errors
    /// Refuses mismatched account/zone digests, stale authority, delegation mismatches, and any
    /// unconfirmed receipt.
    #[expect(
        clippy::too_many_arguments,
        reason = "unified account TXT write binds credential, admission, account/zone digests, record, delegation, and guard explicitly"
    )]
    pub async fn add_account_verification_txt_guarded(
        &mut self,
        credential: &CloudflareRegistrarCredential,
        admission: &ProviderAdmission,
        expected_binding: Option<&ProviderStoredCredentialBinding>,
        connection_digest: &str,
        expected_account_digest: &str,
        expected_zone_digest: &str,
        record: &CloudflareVerificationTxt,
        delegation: &CloudflareVerificationDelegation,
        guard: &mut CloudflareProviderGuard<'_>,
    ) -> Result<(), CloudflareProviderError> {
        admit_cloudflare_execution(
            admission,
            ProviderExecution::DnsVerificationTxtWrite,
            expected_binding,
        )?;
        if record.zone != delegation.zone || delegation.nameservers.is_empty() {
            return Err(CloudflareProviderError::InvalidInput);
        }
        let zone = self
            .resolve_account_verification_zone(
                credential,
                ProviderExecution::DnsVerificationTxtWrite,
                admission,
                expected_binding,
                connection_digest,
                expected_account_digest,
                expected_zone_digest,
                &record.zone,
                guard,
            )
            .await?;
        if delegation.nameservers != zone.authoritative_nameservers {
            return Err(CloudflareProviderError::InvalidInput);
        }
        self.send_verification_txt(
            &zone.id,
            credential.token(),
            admission,
            expected_binding,
            record,
            guard,
        )
        .await
    }

    /// Sends one already claimed verification TXT record to the current delegated zone.
    ///
    /// # Errors
    /// Refuses a zone or credential mismatch and any unconfirmed receipt. The caller verifies the
    /// currently delegated nameservers and must reconcile any possible dispatch with a fresh read.
    pub async fn add_verification_txt_guarded(
        &mut self,
        plan: &(impl CloudflareCredentialObservationPlan + ?Sized),
        admission: &ProviderAdmission,
        expected_binding: Option<&ProviderStoredCredentialBinding>,
        record: &CloudflareVerificationTxt,
        delegation: &CloudflareVerificationDelegation,
        guard: &mut CloudflareProviderGuard<'_>,
    ) -> Result<(), CloudflareProviderError> {
        admit_cloudflare_execution(
            admission,
            ProviderExecution::DnsVerificationTxtWrite,
            expected_binding,
        )?;
        if record.zone != delegation.zone {
            return Err(CloudflareProviderError::InvalidInput);
        }
        let credential = load_observation_credential(plan, guard)?;
        let token = credential
            .token()
            .ok_or(CloudflareProviderError::InvalidInput)?;
        self.add_verification_txt_for_zone(
            credential.zone_id(),
            token,
            admission,
            expected_binding,
            record,
            &delegation.nameservers,
            guard,
        )
        .await
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "ProviderAdmission and expected credential binding travel explicitly with each Cloudflare verification request"
    )]
    pub(super) async fn add_verification_txt_for_zone(
        &mut self,
        zone_id: &str,
        token: &str,
        admission: &ProviderAdmission,
        expected_binding: Option<&ProviderStoredCredentialBinding>,
        record: &CloudflareVerificationTxt,
        delegated_nameservers: &[String],
        guard: &mut CloudflareProviderGuard<'_>,
    ) -> Result<(), CloudflareProviderError> {
        admit_cloudflare_execution(
            admission,
            ProviderExecution::DnsVerificationTxtWrite,
            expected_binding,
        )?;
        self.require_verification_zone(
            zone_id,
            token,
            ProviderExecution::DnsVerificationTxtWrite,
            admission,
            expected_binding,
            record,
            Some(delegated_nameservers),
            guard,
        )
        .await?;
        self.send_verification_txt(
            zone_id,
            token,
            admission,
            expected_binding,
            record,
            guard,
        )
        .await
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "ProviderAdmission and expected credential binding travel explicitly with each Cloudflare verification request"
    )]
    async fn require_verification_zone(
        &mut self,
        zone_id: &str,
        token: &str,
        execution: ProviderExecution,
        admission: &ProviderAdmission,
        expected_binding: Option<&ProviderStoredCredentialBinding>,
        record: &CloudflareVerificationTxt,
        delegated_nameservers: Option<&[String]>,
        guard: &mut CloudflareProviderGuard<'_>,
    ) -> Result<(), CloudflareProviderError> {
        let zone = self
            .request_zone(zone_id, token, execution, admission, expected_binding, guard)
            .await?;
        if zone.name != record.zone
            || zone.status != CloudflareProviderZoneStatus::Active
            || delegated_nameservers.is_some_and(|expected| {
                expected.is_empty() || expected != zone.authoritative_nameservers.as_slice()
            })
        {
            return Err(CloudflareProviderError::InvalidInput);
        }
        guard()
    }

    async fn send_verification_txt(
        &mut self,
        zone_id: &str,
        token: &str,
        admission: &ProviderAdmission,
        expected_binding: Option<&ProviderStoredCredentialBinding>,
        record: &CloudflareVerificationTxt,
        guard: &mut CloudflareProviderGuard<'_>,
    ) -> Result<(), CloudflareProviderError> {
        let operation = CloudflareProviderOperation::CreateVerificationTxt(record.body()?);
        let request = CloudflareProviderRequest {
            origin: ORIGIN,
            operation,
            path: format!("{API_PREFIX}/zones/{zone_id}/dns_records"),
            query: String::new(),
            accept: "application/json",
            authorization: Zeroizing::new(format!("Bearer {token}")),
        };
        guard()?;
        admit_cloudflare_execution(
            admission,
            ProviderExecution::DnsVerificationTxtWrite,
            expected_binding,
        )?;
        let response = self.transport.execute(request, guard).await?;
        guard()?;
        let receipt: CreateTxtReceipt = parse_bounded_json(&checked_response(response)?)?;
        let _ = &receipt.messages;
        if !receipt.success || !receipt.errors.is_empty() {
            return Err(CloudflareProviderError::InvalidResponse);
        }
        let observed = validate_record(receipt.result, CloudflareRecordType::TXT, &record.zone)?;
        if observed.name != record.owner || !record.matches_content(&observed.content)? {
            return Err(CloudflareProviderError::InvalidResponse);
        }
        guard()
    }
}

/// Recursive public NS observation made natively before checking a Cloudflare Zone.
#[derive(PartialEq, Eq)]
pub struct CloudflareVerificationDelegation {
    zone: String,
    nameservers: Vec<String>,
}

impl CloudflareVerificationDelegation {
    #[cfg(test)]
    pub(super) fn for_test(zone: &str, nameservers: Vec<String>) -> Self {
        Self {
            zone: zone.to_owned(),
            nameservers,
        }
    }

    /// Reads the public resolver's NS set using Cloudflare's fixed DNS-over-HTTPS endpoint.
    ///
    /// # Errors
    /// Rejects stale authority, invalid zone names, or incomplete and mismatched DNS responses.
    pub async fn observe_guarded(
        zone: &str,
        admission: &ProviderAdmission,
        expected_binding: Option<&ProviderStoredCredentialBinding>,
        guard: &mut CloudflareProviderGuard<'_>,
    ) -> Result<Self, CloudflareProviderError> {
        use futures_util::StreamExt;
        use reqwest::{Client, header, redirect, retry};
        use std::time::Duration;

        const RESPONSE_LIMIT: usize = 8192;
        admit_cloudflare_execution(admission, ProviderExecution::DnsObserve, expected_binding)?;
        guard()?;
        if normalize_fqdn(zone).is_none() {
            return Err(CloudflareProviderError::InvalidInput);
        }
        let client = Client::builder()
            .https_only(true)
            .no_proxy()
            .redirect(redirect::Policy::none())
            .retry(retry::never())
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(12))
            .build()
            .map_err(|_| CloudflareProviderError::Transport)?;
        guard()?;
        admit_cloudflare_execution(admission, ProviderExecution::DnsObserve, expected_binding)?;
        let response = client
            .get(format!(
                "https://cloudflare-dns.com/dns-query?name={zone}&type=NS"
            ))
            .header(header::ACCEPT, "application/dns-json")
            .send()
            .await
            .map_err(|_| CloudflareProviderError::Transport)?;
        guard()?;
        if response.status() != reqwest::StatusCode::OK
            || response
                .headers()
                .get(header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok())
                .and_then(|v| v.split(';').next())
                != Some("application/dns-json")
        {
            return Err(CloudflareProviderError::InvalidResponse);
        }
        let mut body = Vec::new();
        let mut chunks = response.bytes_stream();
        loop {
            guard()?;
            let next = chunks.next().await;
            guard()?;
            let Some(chunk) = next else {
                break;
            };
            let chunk = chunk.map_err(|_| CloudflareProviderError::Transport)?;
            if body.len().saturating_add(chunk.len()) > RESPONSE_LIMIT {
                return Err(CloudflareProviderError::ResponseLimit);
            }
            body.extend_from_slice(&chunk);
        }
        let nameservers = parse_public_ns(&body, zone)?;
        guard()?;
        Ok(Self {
            zone: zone.to_owned(),
            nameservers,
        })
    }
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
#[expect(
    clippy::struct_excessive_bools,
    reason = "the DNS JSON flags are independent wire booleans"
)]
struct PublicDnsAnswer {
    #[serde(rename = "Status")]
    status: u16,
    #[serde(rename = "TC")]
    truncated: bool,
    #[serde(rename = "RD")]
    _recursion_requested: bool,
    #[serde(rename = "RA")]
    _recursion_available: bool,
    #[serde(rename = "AD")]
    _authenticated: bool,
    #[serde(rename = "CD")]
    _checking_disabled: bool,
    #[serde(rename = "Question")]
    question: Vec<PublicDnsQuestion>,
    #[serde(rename = "Answer", default)]
    answer: Vec<PublicDnsRecord>,
    #[serde(rename = "Comment", default)]
    _comment: Option<String>,
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct PublicDnsQuestion {
    name: String,
    #[serde(rename = "type")]
    kind: u16,
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct PublicDnsRecord {
    name: String,
    #[serde(rename = "type")]
    kind: u16,
    #[serde(rename = "TTL")]
    _ttl: u32,
    data: String,
}

fn matches_zone_name(wire_name: &str, zone: &str) -> bool {
    wire_name
        .strip_suffix('.')
        .unwrap_or(wire_name)
        .eq_ignore_ascii_case(zone)
}

fn parse_public_ns(body: &[u8], zone: &str) -> Result<Vec<String>, CloudflareProviderError> {
    let invalid = CloudflareProviderError::InvalidResponse;
    let reply: PublicDnsAnswer = parse_bounded_json(body)?;
    let [question] = reply.question.as_slice() else {
        return Err(invalid);
    };
    if reply.status != 0
        || reply.truncated
        || question.kind != 2
        || !matches_zone_name(&question.name, zone)
        || !(1..=32).contains(&reply.answer.len())
    {
        return Err(invalid);
    }
    let mut nameservers = Vec::with_capacity(reply.answer.len());
    for record in reply.answer {
        if record.kind != 2 || !matches_zone_name(&record.name, zone) {
            return Err(invalid);
        }
        let hostname = record
            .data
            .strip_suffix('.')
            .unwrap_or(&record.data)
            .to_ascii_lowercase();
        nameservers.push(normalize_fqdn(&hostname).ok_or(invalid)?);
    }
    nameservers.sort_unstable();
    if nameservers.windows(2).any(|pair| pair[0] == pair[1]) {
        return Err(invalid);
    }
    Ok(nameservers)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn public_ns_response_rejects_cross_name_and_truncation() {
        let expected = ["alpha.example.com", "beta.example.com"];
        let mut body = serde_json::json!({
            "Status":0,"TC":false,"RD":true,"RA":true,"AD":false,"CD":false,
            "Question":[{"name":"example.test.","type":2}],
            "Answer":[
                {"name":"example.test.","type":2,"TTL":60,"data":"beta.example.com."},
                {"name":"example.test.","type":2,"TTL":60,"data":"Alpha.example.com."},
            ],
        });
        let decode = |value: &serde_json::Value| {
            parse_public_ns(&serde_json::to_vec(value).unwrap(), "example.test")
        };
        assert_eq!(decode(&body).unwrap(), expected);
        body["Question"][0]["name"] = serde_json::json!("another.test.");
        assert!(decode(&body).is_err());
        body["Question"][0]["name"] = serde_json::json!("example.test.");
        body["TC"] = serde_json::json!(true);
        assert!(decode(&body).is_err());
        body["TC"] = serde_json::json!(false);
        body["Answer"][0]["name"] = serde_json::json!("outside.test.");
        assert!(decode(&body).is_err());
    }

    #[test]
    fn public_ns_response_accepts_cloudflare_doh_untrailing_names_and_rejects_malformed() {
        let decode = |value: &serde_json::Value| {
            parse_public_ns(&serde_json::to_vec(value).unwrap(), "aie.cc")
        };
        let doh = serde_json::json!({
            "Status": 0, "TC": false, "RD": true, "RA": true, "AD": false, "CD": false,
            "Question": [{"name": "aie.cc", "type": 2}],
            "Answer": [
                {"name": "aie.cc", "type": 2, "TTL": 86400, "data": "hans.ns.cloudflare.com."},
                {"name": "AIE.CC", "type": 2, "TTL": 86400, "data": "Maleah.NS.Cloudflare.Com."}
            ]
        });
        assert_eq!(
            decode(&doh).unwrap(),
            vec!["hans.ns.cloudflare.com", "maleah.ns.cloudflare.com"]
        );

        let untrailed_data = serde_json::json!({
            "Status": 0, "TC": false, "RD": true, "RA": true, "AD": false, "CD": false,
            "Question": [{"name": "aie.cc", "type": 2}],
            "Answer": [
                {"name": "aie.cc", "type": 2, "TTL": 86400, "data": "hans.ns.cloudflare.com"},
                {"name": "aie.cc", "type": 2, "TTL": 86400, "data": "maleah.ns.cloudflare.com"}
            ]
        });
        assert_eq!(
            decode(&untrailed_data).unwrap(),
            vec!["hans.ns.cloudflare.com", "maleah.ns.cloudflare.com"]
        );

        let invalid_cases = [
            serde_json::json!({
                "Status": 0, "TC": false, "RD": true, "RA": true, "AD": false, "CD": false,
                "Question": [{"name": "aie.cc..", "type": 2}],
                "Answer": [{"name": "aie.cc", "type": 2, "TTL": 60, "data": "hans.ns.cloudflare.com."}]
            }),
            serde_json::json!({
                "Status": 0, "TC": false, "RD": true, "RA": true, "AD": false, "CD": false,
                "Question": [{"name": "aie.cc", "type": 2}],
                "Answer": [{"name": "aie.cc..", "type": 2, "TTL": 60, "data": "hans.ns.cloudflare.com."}]
            }),
            serde_json::json!({
                "Status": 0, "TC": false, "RD": true, "RA": true, "AD": false, "CD": false,
                "Question": [{"name": "aie.cc", "type": 2}],
                "Answer": [{"name": "aie.cc", "type": 2, "TTL": 60, "data": "hans.ns.cloudflare.com.."}]
            }),
            serde_json::json!({
                "Status": 0, "TC": false, "RD": true, "RA": true, "AD": false, "CD": false,
                "Question": [{"name": "aie.cc", "type": 2}],
                "Answer": [{"name": "sub.aie.cc", "type": 2, "TTL": 60, "data": "hans.ns.cloudflare.com."}]
            }),
            serde_json::json!({
                "Status": 0, "TC": false, "RD": true, "RA": true, "AD": false, "CD": false,
                "Question": [{"name": "other.cc", "type": 2}],
                "Answer": [{"name": "other.cc", "type": 2, "TTL": 60, "data": "hans.ns.cloudflare.com."}]
            }),
            serde_json::json!({
                "Status": 0, "TC": false, "RD": true, "RA": true, "AD": false, "CD": false,
                "Question": [{"name": "aie.cc", "type": 2}],
                "Answer": [
                    {"name": "aie.cc", "type": 2, "TTL": 60, "data": "hans.ns.cloudflare.com."},
                    {"name": "aie.cc", "type": 2, "TTL": 60, "data": "hans.ns.cloudflare.com"}
                ]
            }),
        ];
        for bad in invalid_cases {
            assert!(
                matches!(decode(&bad), Err(CloudflareProviderError::InvalidResponse)),
                "expected InvalidResponse for {bad}"
            );
        }
    }

    #[test]
    fn cloudflare_verification_txt_apex_and_relative_names_never_leave_the_zone() {
        let apex = CloudflareVerificationTxt::new("example.test", "@", "token").unwrap();
        assert_eq!(apex.owner, "example.test");
        let relative =
            CloudflareVerificationTxt::new("example.test", "_proof.owner", "token").unwrap();
        assert_eq!(relative.owner_name(), "_proof.owner.example.test");
        let rotated = CloudflareVerificationTxt::new("example.test", "@", "new-token").unwrap();
        assert_ne!(apex.plan_digest(), rotated.plan_digest());
        assert_ne!(apex.plan_digest(), relative.plan_digest());
        for owner in [
            "outside.test.",
            "",
            "*",
            "_proof..outside",
            "/path",
            "Mixed",
        ] {
            assert!(CloudflareVerificationTxt::new("example.test", owner, "token").is_err());
        }
        assert!(CloudflareVerificationTxt::new("example.test", "@", "line\nbreak").is_err());
    }

    #[test]
    fn regular_observations_match_saved_verification_digests_without_the_plaintext() {
        let raw = configuration_digest("example.test", "_proof.example.test", "proof").unwrap();
        assert_eq!(
            configuration_digest("example.test", "_proof.example.test", r#""\112ro" "of""#),
            Some(raw.clone())
        );
        assert_ne!(
            configuration_digest("example.test", "_proof.example.test", "other"),
            Some(raw.clone())
        );
        assert_ne!(
            configuration_digest("example.test", "example.test", "proof"),
            Some(raw)
        );
        assert!(configuration_digest("example.test", "wrong.test", "proof").is_none());
    }

    #[test]
    fn cloudflare_verification_txt_uses_dns_character_string_boundaries_and_exact_value() {
        let value = "a".repeat(255) + "B";
        let record = CloudflareVerificationTxt::new("example.test", "@", &value).unwrap();
        let body: serde_json::Value = serde_json::from_slice(&record.body().unwrap()).unwrap();
        let content = body["content"].as_str().unwrap();
        assert_eq!(body["name"], "example.test");
        assert_eq!(body["type"], "TXT");
        assert_eq!(body["ttl"], 1);
        assert_eq!(content, format!("\"{}\" \"B\"", "a".repeat(255)));
        assert_eq!(record.matches_content(content), Ok(true));
        assert_eq!(record.matches_content(&value), Ok(true));
        assert_eq!(
            record.matches_content(&content.to_ascii_lowercase()),
            Ok(false)
        );
        assert!(record.matches_content(&format!("\"{value}\"")).is_err());
        let escaped = CloudflareVerificationTxt::new("example.test", "@", "proof").unwrap();
        assert_eq!(escaped.matches_content(r#""\112ro" "of""#), Ok(true));
        assert!(escaped.matches_content(r#""\999roof""#).is_err());
    }
}
