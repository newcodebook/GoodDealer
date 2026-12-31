//! Closed execution-evidence signing for ADR-0036 `ProviderExecutionEvidenceV2`.
//! Host owns authorization and validates every claim before touching the device identity key.

use super::{
    DesktopDeviceIdentity, DesktopDeviceIdentityError, read_canonical_frame, read_exact_frame,
};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use ring::signature::{ED25519, Ed25519KeyPair, UnparsedPublicKey};
use serde::de::{MapAccess, Visitor};
use serde::{Deserialize, Deserializer};
use serde_json::{Map, Value, json};
use sha2::{Digest as _, Sha256};

const APPROVAL_DOMAIN: &str = "GOODDEALER-PROVIDER-ACTION-APPROVAL-V2";
const APPROVAL_ENVELOPE_DOMAIN: &str = "GOODDEALER-PROVIDER-ACTION-APPROVAL-ENVELOPE-V2";
const DISPATCH_KEY_DOMAIN: &str = "GOODDEALER-PROVIDER-ACTION-DISPATCH-KEY-V2";
const AUDIT_DOMAIN: &str = "GOODDEALER-DEVICE-AUDIT-EVENT-V1";
const AUDIT_HASH_DOMAIN: &str = "GOODDEALER-DEVICE-AUDIT-EVENT-HASH-V1";
const AUDIT_CHAIN_DOMAIN: &str = "GOODDEALER-DEVICE-AUDIT-CHAIN-V1";
const AUDIT_CHAIN_GENESIS: &[u8] = b"GOODDEALER-DEVICE-AUDIT-CHAIN-GENESIS-V1";
const FACT_DOMAIN: &str = "GOODDEALER-EXECUTION-FACT-V1";
const MAX_TRANSCRIPT: usize = 32_768;
const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;

const VALID_PLATFORMS: [&str; 12] = [
    "22cn",
    "afternic",
    "aliyun",
    "atom",
    "cloudflare",
    "dynadot",
    "ename",
    "godaddy",
    "namecheap",
    "porkbun",
    "sedo",
    "spaceship",
];

const VALID_INTENTS: [&str; 6] = [
    "publish_listings",
    "reprice_listings",
    "update_listing_terms",
    "delist_listings",
    "reactivate_ownership_review",
    "switch_dns_provider",
];

const VALID_REFUSAL_REASONS: [&str; 11] = [
    "precondition_changed",
    "connection_changed",
    "already_present",
    "already_absent",
    "listing_absent",
    "delegation_mismatch",
    "provider_state_blocked",
    "cooldown",
    "prior_outcome_unknown",
    "parent_step_failed",
    "official_api_absent",
];

type Object = Map<String, Value>;

impl DesktopDeviceIdentity {
    /// Signs only a closed, device-bound ADR-0036 v2 provider action item approval transcript.
    ///
    /// # Errors
    /// Rejects another purpose, unknown/invalid claims, mismatched capability/role, or a different device/key.
    pub fn sign_provider_action_approval_transcript(
        &self,
        transcript: &[u8],
    ) -> Result<[u8; 64], DesktopDeviceIdentityError> {
        let object = decode(transcript, APPROVAL_DOMAIN)
            .ok_or(DesktopDeviceIdentityError::SigningRejected)?;
        if !v2_approval(&object) || !self.owns(&object) {
            return Err(DesktopDeviceIdentityError::SigningRejected);
        }
        self.sign_validated(transcript)
    }

    /// Signs only a closed workspace device audit event after verifying chain and event hashes.
    ///
    /// # Errors
    /// Rejects another purpose, hash/chain mismatch, invalid payload, or different device/key.
    pub fn sign_device_audit_event_transcript(
        &self,
        transcript: &[u8],
    ) -> Result<[u8; 64], DesktopDeviceIdentityError> {
        let object =
            decode(transcript, AUDIT_DOMAIN).ok_or(DesktopDeviceIdentityError::SigningRejected)?;
        if !audit(&object) || !self.owns(&object) {
            return Err(DesktopDeviceIdentityError::SigningRejected);
        }
        self.sign_validated(transcript)
    }

    /// Signs only a closed local dispatch claim after verifying its embedded signed approval envelope.
    ///
    /// # Errors
    /// Rejects altered evidence, another purpose, invalid fields, or mismatched device/key/item.
    pub fn sign_execution_fact_transcript(
        &self,
        transcript: &[u8],
    ) -> Result<[u8; 64], DesktopDeviceIdentityError> {
        let object =
            decode(transcript, FACT_DOMAIN).ok_or(DesktopDeviceIdentityError::SigningRejected)?;
        if !fact(&object, &self.public_key) || !self.owns(&object) {
            return Err(DesktopDeviceIdentityError::SigningRejected);
        }
        self.sign_validated(transcript)
    }

    fn owns(&self, object: &Object) -> bool {
        text(object, "sourceDeviceId") == Some(self.device_id.as_str())
            && text(object, "signingKeyId") == Some(self.key_id.as_str())
    }

    // Private only: every caller above has decoded and validated its own fixed purpose.
    fn sign_validated(&self, transcript: &[u8]) -> Result<[u8; 64], DesktopDeviceIdentityError> {
        let pair = Ed25519KeyPair::from_seed_unchecked(&*self.seed)
            .map_err(|_| DesktopDeviceIdentityError::SigningRejected)?;
        pair.sign(transcript)
            .as_ref()
            .try_into()
            .map_err(|_| DesktopDeviceIdentityError::SigningRejected)
    }
}

fn decode(bytes: &[u8], domain: &str) -> Option<Object> {
    if bytes.is_empty() || bytes.len() > MAX_TRANSCRIPT {
        return None;
    }
    let (tag, actual, rest) = read_canonical_frame(bytes)?;
    if tag != b'd' || actual != domain.as_bytes() {
        return None;
    }
    let value = decode_value(read_exact_frame(rest, b'v')?, 0)?;
    value.as_object().cloned()
}

fn decode_value(bytes: &[u8], depth: u8) -> Option<Value> {
    if depth > 4 {
        return None;
    }
    let (tag, payload, rest) = read_canonical_frame(bytes)?;
    if !rest.is_empty() {
        return None;
    }
    match tag {
        b'z' if payload.is_empty() => Some(Value::Null),
        b's' => Some(Value::String(std::str::from_utf8(payload).ok()?.to_owned())),
        b'n' => {
            let number: u64 = std::str::from_utf8(payload).ok()?.parse().ok()?;
            (number <= MAX_SAFE_INTEGER && number.to_string().as_bytes() == payload)
                .then(|| Value::from(number))
        }
        b'a' => {
            let mut result = Vec::new();
            let mut remaining = payload;
            while !remaining.is_empty() {
                if result.len() >= 16 {
                    return None;
                }
                let (tag, entry, rest) = read_canonical_frame(remaining)?;
                if tag != b'e' {
                    return None;
                }
                result.push(decode_value(entry, depth + 1)?);
                remaining = rest;
            }
            Some(Value::Array(result))
        }
        b'o' => {
            let mut result = Object::new();
            let mut remaining = payload;
            let mut previous: Option<&[u8]> = None;
            while !remaining.is_empty() {
                if result.len() >= 40 {
                    return None;
                }
                let (tag, entry, rest) = read_canonical_frame(remaining)?;
                let (key_tag, key, value) = read_canonical_frame(entry)?;
                if tag != b'e'
                    || key_tag != b'k'
                    || key.is_empty()
                    || key.len() > 64
                    || !key.is_ascii()
                    || previous.is_some_and(|old| old >= key)
                {
                    return None;
                }
                previous = Some(key);
                let value = decode_value(read_exact_frame(value, b'v')?, depth + 1)?;
                result.insert(std::str::from_utf8(key).ok()?.to_owned(), value);
                remaining = rest;
            }
            Some(Value::Object(result))
        }
        // Closed v2 evidence schemas contain no booleans, floats, or negative numbers.
        _ => None,
    }
}

fn frame(tag: char, payload: &[u8]) -> Vec<u8> {
    let mut result = format!("{tag}{}:", payload.len()).into_bytes();
    result.extend_from_slice(payload);
    result
}

fn canonical(value: &Value) -> Vec<u8> {
    match value {
        Value::Null => b"z0:".to_vec(),
        Value::String(value) => frame('s', value.as_bytes()),
        Value::Number(value) => frame('n', value.to_string().as_bytes()),
        Value::Array(values) => {
            let mut bytes = Vec::new();
            for item in values {
                bytes.extend(frame('e', &canonical(item)));
            }
            frame('a', &bytes)
        }
        Value::Object(value) => {
            let mut entries = value.iter().collect::<Vec<_>>();
            entries.sort_by_key(|(key, _)| *key);
            let mut bytes = Vec::new();
            for (key, value) in entries {
                let mut entry = frame('k', key.as_bytes());
                entry.extend(frame('v', &canonical(value)));
                bytes.extend(frame('e', &entry));
            }
            frame('o', &bytes)
        }
        Value::Bool(_) => Vec::new(),
    }
}

fn transcript(domain: &str, object: &Object) -> Vec<u8> {
    let mut result = frame('d', domain.as_bytes());
    result.extend(frame('v', &canonical(&Value::Object(object.clone()))));
    result
}

fn hash(domain: &str, object: &Object) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(transcript(domain, object)))
}

fn text<'a>(object: &'a Object, key: &str) -> Option<&'a str> {
    object.get(key)?.as_str()
}

fn literal(object: &Object, key: &str, expected: &str) -> bool {
    text(object, key) == Some(expected)
}

fn number(object: &Object, key: &str) -> Option<u64> {
    object.get(key)?.as_u64()
}

fn integer(object: &Object, key: &str, minimum: u64) -> bool {
    number(object, key).is_some_and(|value| (minimum..=MAX_SAFE_INTEGER).contains(&value))
}

fn keys(object: &Object, expected: &str) -> bool {
    let expected = expected.split_ascii_whitespace().collect::<Vec<_>>();
    object.len() == expected.len() && expected.iter().all(|key| object.contains_key(*key))
}

fn all(object: &Object, names: &str, valid: fn(&str) -> bool) -> bool {
    names
        .split_ascii_whitespace()
        .all(|key| text(object, key).is_some_and(valid))
}

fn base64<const N: usize>(value: &str) -> Option<[u8; N]> {
    if value.len() > 4 * N {
        return None;
    }
    let bytes = URL_SAFE_NO_PAD.decode(value).ok()?;
    (URL_SAFE_NO_PAD.encode(&bytes) == value).then_some(())?;
    bytes.try_into().ok()
}

fn digest(value: &str) -> bool {
    base64::<32>(value).is_some()
}

fn nullable_digest(object: &Object, key: &str) -> bool {
    match object.get(key) {
        Some(Value::Null) => true,
        Some(Value::String(value)) => digest(value),
        _ => false,
    }
}

fn identifier(value: &str) -> bool {
    super::valid_identifier(value)
}

fn uuid(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 36
        && bytes[14] == b'4'
        && matches!(bytes[19], b'8' | b'9' | b'a' | b'b')
        && bytes.iter().enumerate().all(|(index, byte)| {
            if matches!(index, 8 | 13 | 18 | 23) {
                *byte == b'-'
            } else {
                byte.is_ascii_digit() || (b'a'..=b'f').contains(byte)
            }
        })
}

fn timestamp(value: &str) -> bool {
    let b = value.as_bytes();
    if b.len() != 20
        || b[19] != b'Z'
        || b[4] != b'-'
        || b[7] != b'-'
        || b[10] != b'T'
        || b[13] != b':'
        || b[16] != b':'
        || !b[..19]
            .iter()
            .enumerate()
            .all(|(i, c)| matches!(i, 4 | 7 | 10 | 13 | 16) || c.is_ascii_digit())
    {
        return false;
    }
    let n = |start: usize, end: usize| value[start..end].parse::<u32>().unwrap_or(u32::MAX);
    let year = n(0, 4);
    let month = n(5, 7);
    let day = n(8, 10);
    let leap = year.is_multiple_of(4) && (!year.is_multiple_of(100) || year.is_multiple_of(400));
    let days = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if leap => 29,
        2 => 28,
        _ => 0,
    };
    (1..=days).contains(&day) && n(11, 13) < 24 && n(14, 16) < 60 && n(17, 19) < 60
}

fn common_version(object: &Object, version: u64) -> bool {
    number(object, "schemaVersion") == Some(version)
        && number(object, "signatureTranscriptVersion") == Some(1)
        && all(
            object,
            "sourceDeviceId workspaceId signingKeyId",
            identifier,
        )
        && all(object, "trustedTimeAnchorId", digest)
        && ["activeLeaseEpoch", "credentialEpoch", "signingKeyVersion"]
            .iter()
            .all(|key| integer(object, key, 1))
        && integer(object, "monotonicDeltaMs", 0)
}

fn action_role(action_kind: &str) -> Option<&'static str> {
    match action_kind {
        "create_listing"
        | "reprice_listing"
        | "update_terms"
        | "delist_listing"
        | "reactivate_ownership_review" => Some("marketplace"),
        "dns_zone_provision"
        | "dns_record_import"
        | "dns_verification_txt_publish"
        | "dns_zone_delete" => Some("dns"),
        "registrar_nameserver_update" => Some("registrar"),
        _ => None,
    }
}

fn is_commercial_write_capability(value: &str) -> bool {
    matches!(
        value,
        "22cn:dns:write"
            | "22cn:marketplace:write"
            | "22cn:registrar:write"
            | "afternic:marketplace:write"
            | "aliyun:dns:write"
            | "aliyun:registrar:write"
            | "atom:marketplace:write"
            | "cloudflare:dns:write"
            | "ename:dns:write"
            | "ename:marketplace:write"
            | "ename:registrar:write"
            | "godaddy:dns:write"
            | "godaddy:registrar:write"
            | "namecheap:dns:write"
            | "namecheap:registrar:write"
            | "porkbun:dns:write"
            | "porkbun:registrar:write"
            | "sedo:marketplace:write"
            | "spaceship:dns:write"
            | "spaceship:marketplace:write"
            | "spaceship:registrar:write"
    )
}

fn valid_target_binding(object: &Object, effect: &str, with_digests: bool) -> bool {
    let Some(platform) = text(object, "platform") else {
        return false;
    };
    let Some(action_kind) = text(object, "actionKind") else {
        return false;
    };
    let Some(role) = action_role(action_kind) else {
        return false;
    };
    VALID_PLATFORMS.contains(&platform)
        && literal(object, "capability", &format!("{platform}:{role}:{effect}"))
        && (!with_digests || all(object, "connectionDigest targetDigest termsDigest", digest))
}

fn v2_approval(object: &Object) -> bool {
    keys(
        object,
        "schemaVersion typ aud approvedOperationId operationId planId planHash targetCount targetSetDigest operationItemId platform capability actionKind connectionDigest targetDigest termsDigest parentItemId parentTermsDigest accountId workspaceId sourceDeviceId activeLeaseEpoch credentialEpoch signingKeyId signingKeyVersion authorizationHash trustedTimeAnchorId monotonicDeltaMs approvedAt signatureTranscriptVersion",
    ) && common_version(object, 2)
        && literal(object, "typ", "gd.provider-action-approval.v2")
        && literal(object, "aud", "gooddealer-cloud/execution-evidence")
        && all(
            object,
            "approvedOperationId operationId planId operationItemId",
            uuid,
        )
        && all(object, "planHash targetSetDigest authorizationHash", digest)
        && number(object, "targetCount").is_some_and(|n| (1..=1000).contains(&n))
        && valid_target_binding(object, "write", true)
        && match (object.get("parentItemId"), object.get("parentTermsDigest")) {
            (Some(Value::Null), Some(Value::Null)) => true,
            (Some(Value::String(parent_id)), Some(Value::String(parent_terms))) => {
                uuid(parent_id)
                    && digest(parent_terms)
                    && Some(parent_id.as_str()) != text(object, "operationItemId")
            }
            _ => false,
        }
        && all(object, "accountId", identifier)
        && all(object, "approvedAt", timestamp)
}

fn validate_reconciled_outcome(action_kind: &str, outcome: &str, reason: Option<&str>) -> bool {
    let is_delete_like = matches!(action_kind, "delist_listing" | "dns_zone_delete");
    match outcome {
        "matched" => reason.is_none(),
        "pending" => reason == Some("postcondition_pending"),
        "verification_pending" => reason == Some("ownership_verifying"),
        "absent" => {
            if is_delete_like {
                reason.is_none()
            } else {
                reason == Some("postcondition_pending")
            }
        }
        "different" => {
            reason == Some("postcondition_pending")
                || (is_delete_like && reason == Some("still_present"))
        }
        "rejected" => reason == Some("provider_rejected"),
        "read_failed" => reason == Some("read_failed"),
        "conflict" => matches!(
            reason,
            Some("precondition_changed" | "connection_changed" | "provider_state_blocked")
        ),
        _ => false,
    }
}

fn approved_audit_payload(payload: &Object, event: &Object) -> bool {
    let Some(caps) = payload
        .get("requiredCapabilities")
        .and_then(Value::as_array)
    else {
        return false;
    };
    let caps_ok = (1..=8).contains(&caps.len())
        && caps.iter().enumerate().all(|(idx, val)| {
            val.as_str().is_some_and(|cap| {
                is_commercial_write_capability(cap)
                    && (idx == 0 || caps[idx - 1].as_str().is_some_and(|prev| prev < cap))
            })
        });
    keys(
        payload,
        "schemaVersion stage intentKind primaryPlatform requiredCapabilities approvedOperationId operationId planId planHash targetCount targetSetDigest",
    ) && caps_ok
        && text(payload, "intentKind").is_some_and(|i| VALID_INTENTS.contains(&i))
        && text(payload, "primaryPlatform").is_some_and(|p| VALID_PLATFORMS.contains(&p))
        && all(payload, "approvedOperationId operationId planId", uuid)
        && all(payload, "planHash targetSetDigest", digest)
        && number(payload, "targetCount").is_some_and(|n| (1..=1000).contains(&n))
        && literal(event, "actorKind", "user")
        && literal(event, "targetType", "provider_action_approval")
        && payload.get("approvedOperationId") == event.get("targetRef")
        && literal(event, "eventType", "approved_operation_execution")
        && literal(event, "authorizationSource", "approved_operation")
}

fn reconciled_audit_payload(payload: &Object, event: &Object) -> bool {
    let reason = match payload.get("reason") {
        Some(Value::Null) => Some(None),
        Some(Value::String(s)) => Some(Some(s.as_str())),
        _ => None,
    };
    keys(
        payload,
        "schemaVersion stage platform capability actionKind operationId operationItemId attemptId originalExecutionFactId originalExecutionFactDigest originalSourceDeviceId originalActiveLeaseEpoch outcome reason",
    ) && valid_target_binding(payload, "observe", false)
        && all(
            payload,
            "operationId operationItemId attemptId originalExecutionFactId",
            uuid,
        )
        && all(payload, "originalExecutionFactDigest", digest)
        && all(payload, "originalSourceDeviceId", identifier)
        && integer(payload, "originalActiveLeaseEpoch", 1)
        && reason.is_some_and(|r| {
            text(payload, "actionKind")
                .zip(text(payload, "outcome"))
                .is_some_and(|(a, o)| validate_reconciled_outcome(a, o, r))
        })
        && attempt_audit_headers(
            payload,
            event,
            "runtime_security_lifecycle",
            "runtime_security_context",
        )
}

fn audit_payload(payload: &Object, event: &Object) -> bool {
    if number(payload, "schemaVersion") != Some(2) {
        return false;
    }
    match text(payload, "stage") {
        Some("approved") => approved_audit_payload(payload, event),
        Some("dispatch_claimed") => {
            keys(
                payload,
                "schemaVersion stage platform capability actionKind connectionDigest targetDigest termsDigest approvedOperationId operationId operationItemId attemptId planHash approvalEnvelopeDigest attemptNo preflightObservationDigest",
            ) && valid_target_binding(payload, "write", true)
                && all(
                    payload,
                    "approvedOperationId operationId operationItemId attemptId",
                    uuid,
                )
                && all(payload, "planHash approvalEnvelopeDigest", digest)
                && number(payload, "attemptNo") == Some(1)
                && nullable_digest(payload, "preflightObservationDigest")
                && attempt_audit_headers(
                    payload,
                    event,
                    "approved_operation_execution",
                    "approved_operation",
                )
        }
        Some("preflight_refused") => {
            keys(
                payload,
                "schemaVersion stage platform capability actionKind connectionDigest targetDigest termsDigest approvedOperationId operationId operationItemId attemptId planHash approvalEnvelopeDigest reason",
            ) && valid_target_binding(payload, "write", true)
                && all(
                    payload,
                    "approvedOperationId operationId operationItemId attemptId",
                    uuid,
                )
                && all(payload, "planHash approvalEnvelopeDigest", digest)
                && text(payload, "reason").is_some_and(|r| VALID_REFUSAL_REASONS.contains(&r))
                && attempt_audit_headers(
                    payload,
                    event,
                    "runtime_security_lifecycle",
                    "runtime_security_context",
                )
        }
        Some("preflight_satisfied") => {
            keys(
                payload,
                "schemaVersion stage platform capability actionKind connectionDigest targetDigest termsDigest approvedOperationId operationId operationItemId attemptId planHash approvalEnvelopeDigest",
            ) && valid_target_binding(payload, "write", true)
                && all(
                    payload,
                    "approvedOperationId operationId operationItemId attemptId",
                    uuid,
                )
                && all(payload, "planHash approvalEnvelopeDigest", digest)
                && attempt_audit_headers(
                    payload,
                    event,
                    "runtime_security_lifecycle",
                    "runtime_security_context",
                )
        }
        Some("reconciled") => reconciled_audit_payload(payload, event),
        _ => false,
    }
}

fn attempt_audit_headers(
    payload: &Object,
    event: &Object,
    event_type: &str,
    auth_source: &str,
) -> bool {
    literal(event, "actorKind", "device_service")
        && literal(event, "targetType", "provider_action_attempt")
        && payload.get("attemptId") == event.get("targetRef")
        && literal(event, "eventType", event_type)
        && literal(event, "authorizationSource", auth_source)
}

fn audit(object: &Object) -> bool {
    if !keys(
        object,
        "schemaVersion auditEventId auditEventKind eventType accountId actorKind authorizationSource targetType targetRef sourceDeviceId credentialEpoch chainId auditSequence previousHash eventHash occurredAt signingKeyId signingKeyVersion signingKeyPurpose trustedTimeAnchorId monotonicDeltaMs authorizationContextHash signatureTranscriptVersion payloadRedacted scopeKind workspaceId activeLeaseEpoch",
    ) || !common_version(object, 1)
        || !literal(object, "auditEventKind", "device")
        || !literal(object, "scopeKind", "workspace")
        || !literal(object, "signingKeyPurpose", "device_identity_audit")
        || !all(object, "auditEventId targetRef", uuid)
        || !all(object, "accountId", identifier)
        || !all(
            object,
            "chainId previousHash eventHash authorizationContextHash",
            digest,
        )
        || !all(object, "occurredAt", timestamp)
        || !integer(object, "auditSequence", 1)
        || !object
            .get("payloadRedacted")
            .and_then(Value::as_object)
            .is_some_and(|p| audit_payload(p, object))
    {
        return false;
    }
    let mut unhashed = object.clone();
    unhashed.remove("eventHash");
    if text(object, "eventHash") != Some(hash(AUDIT_HASH_DOMAIN, &unhashed).as_str()) {
        return false;
    }
    let chain = json!({
        "scope": "workspace",
        "workspaceId": object["workspaceId"],
        "sourceDeviceId": object["sourceDeviceId"],
        "activeLeaseEpoch": object["activeLeaseEpoch"]
    });
    text(object, "chainId")
        == Some(hash(AUDIT_CHAIN_DOMAIN, chain.as_object().expect("json object")).as_str())
        && (number(object, "auditSequence") != Some(1)
            || text(object, "previousHash")
                == Some(
                    URL_SAFE_NO_PAD
                        .encode(Sha256::digest(AUDIT_CHAIN_GENESIS))
                        .as_str(),
                ))
}

struct UniqueObject(Object);

impl<'de> Deserialize<'de> for UniqueObject {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct ObjectVisitor;
        impl<'de> Visitor<'de> for ObjectVisitor {
            type Value = UniqueObject;
            fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("one closed approval object")
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                let mut object = Object::new();
                while let Some((key, value)) = map.next_entry::<String, Value>()? {
                    if object.len() >= 40 || object.insert(key, value).is_some() {
                        return Err(serde::de::Error::custom("duplicate or excess field"));
                    }
                }
                Ok(UniqueObject(object))
            }
        }
        deserializer.deserialize_map(ObjectVisitor)
    }
}

fn fact_evidence_and_approval(
    object: &Object,
    payload: &Object,
    evidence: &Object,
    key: &[u8; 32],
) -> bool {
    let Some((mut approved, signature)) = verified_approval(evidence, key) else {
        return false;
    };
    for field in [
        "sourceDeviceId",
        "workspaceId",
        "activeLeaseEpoch",
        "credentialEpoch",
        "signingKeyId",
        "signingKeyVersion",
        "approvedOperationId",
        "operationId",
        "operationItemId",
        "planHash",
    ] {
        if approved.get(field) != object.get(field) {
            return false;
        }
    }
    for field in [
        "platform",
        "capability",
        "actionKind",
        "connectionDigest",
        "targetDigest",
        "termsDigest",
    ] {
        if approved.get(field) != payload.get(field) {
            return false;
        }
    }
    let dispatch_key = json!({
        "schemaVersion": 2,
        "operationId": object["operationId"],
        "operationItemId": object["operationItemId"],
        "attemptNo": 1,
        "localOperationKey": approved["planId"],
    });
    if text(object, "idempotencyKeyHash")
        != Some(
            hash(
                DISPATCH_KEY_DOMAIN,
                dispatch_key.as_object().expect("json object"),
            )
            .as_str(),
        )
        || text(&approved, "approvedAt") > text(object, "requestStartBoundary")
    {
        return false;
    }
    approved.insert(
        "deviceSignature".into(),
        Value::String(URL_SAFE_NO_PAD.encode(signature)),
    );
    let envelope_digest = hash(APPROVAL_ENVELOPE_DOMAIN, &approved);
    text(evidence, "approvedOperationDigest") == Some(envelope_digest.as_str())
        && text(payload, "approvalEnvelopeDigest") == Some(envelope_digest.as_str())
}

fn fact(object: &Object, key: &[u8; 32]) -> bool {
    if !keys(
        object,
        "schemaVersion executionFactId operationId operationItemId workflowNodeId attemptId attemptNo approvedOperationId planHash idempotencyKeyHash sourceDeviceId workspaceId activeLeaseEpoch executionFactSequence eventType evidenceLevel occurredAt signingKeyId signingKeyVersion credentialEpoch trustedTimeAnchorId monotonicDeltaMs requestStartBoundary authorizationHash executionAuthorizationEvidence signatureTranscriptVersion payloadRedacted auditEventRef auditEventHash",
    ) || !common_version(object, 1)
        || !all(
            object,
            "executionFactId operationId operationItemId workflowNodeId attemptId approvedOperationId auditEventRef",
            uuid,
        )
        || number(object, "attemptNo") != Some(1)
        || !integer(object, "executionFactSequence", 1)
        || !all(
            object,
            "planHash idempotencyKeyHash authorizationHash auditEventHash",
            digest,
        )
        || !all(object, "occurredAt requestStartBoundary", timestamp)
        || object.get("occurredAt") != object.get("requestStartBoundary")
        || !literal(object, "eventType", "provider_action_dispatch_claimed")
        || !literal(object, "evidenceLevel", "durable_local_claim")
    {
        return false;
    }

    let Some(payload) = object.get("payloadRedacted").and_then(Value::as_object) else {
        return false;
    };
    if !keys(
        payload,
        "schemaVersion stage platform capability actionKind connectionDigest targetDigest termsDigest dispatchSemantics deduplicationScope approvalEnvelopeDigest preflightObservationDigest",
    ) || number(payload, "schemaVersion") != Some(2)
        || !literal(payload, "stage", "dispatch_claimed")
        || !literal(payload, "dispatchSemantics", "local_claim_only")
        || !literal(payload, "deduplicationScope", "local_only")
        || !valid_target_binding(payload, "write", true)
        || !all(payload, "approvalEnvelopeDigest", digest)
        || !nullable_digest(payload, "preflightObservationDigest")
    {
        return false;
    }

    let Some(evidence) = object
        .get("executionAuthorizationEvidence")
        .and_then(Value::as_object)
    else {
        return false;
    };
    if !keys(
        evidence,
        "approvedOperationDigest approvedOperationEnvelope signingKeyId signingKeyVersion credentialEpoch signatureTranscriptVersion",
    ) || number(evidence, "signatureTranscriptVersion") != Some(1)
        || !all(evidence, "approvedOperationDigest", digest)
        || ["signingKeyId", "signingKeyVersion", "credentialEpoch"]
            .iter()
            .any(|k| evidence.get(*k) != object.get(*k))
    {
        return false;
    }

    fact_evidence_and_approval(object, payload, evidence, key)
}

fn verified_approval(evidence: &Object, key: &[u8; 32]) -> Option<(Object, [u8; 64])> {
    let encoded = text(evidence, "approvedOperationEnvelope")?;
    if encoded.is_empty() || encoded.len() > 8192 {
        return None;
    }
    let bytes = URL_SAFE_NO_PAD.decode(encoded).ok()?;
    if bytes.len() > 6144 || URL_SAFE_NO_PAD.encode(&bytes) != encoded {
        return None;
    }
    let UniqueObject(mut approved) = serde_json::from_slice::<UniqueObject>(&bytes).ok()?;
    let signature = approved
        .remove("deviceSignature")
        .and_then(|v| v.as_str().and_then(base64::<64>))?;
    if !v2_approval(&approved)
        || UnparsedPublicKey::new(&ED25519, key)
            .verify(&transcript(APPROVAL_DOMAIN, &approved), &signature)
            .is_err()
    {
        return None;
    }
    Some((approved, signature))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vector() -> Value {
        serde_json::from_str(include_str!(
            "../../../../packages/protocol/test-vectors/provider-action-evidence/valid.json"
        ))
        .unwrap()
    }

    fn identity() -> DesktopDeviceIdentity {
        DesktopDeviceIdentity::from_test_material("device-01", "fixture-device-key", [85; 32])
    }

    fn unsigned(object: &Value) -> Object {
        let mut map = object.as_object().unwrap().clone();
        map.remove("deviceSignature");
        map
    }

    fn rehash(object: &mut Object) {
        object.remove("eventHash");
        object.insert(
            "eventHash".into(),
            Value::String(hash(AUDIT_HASH_DOMAIN, object)),
        );
    }

    #[test]
    fn v2_evidence_matches_protocol_valid_vectors_and_supports_composite_plans() {
        let device = identity();
        let v = vector();

        // Single-step approval + composite DNS switch & SellerHub+DNS approvals
        for (name, approval_val) in [
            ("approval", &v["approval"]),
            (
                "dnsSwitchComposite.step2Approval",
                &v["dnsSwitchComposite"]["step2Approval"],
            ),
            (
                "publishWithDnsComposite.dnsApproval",
                &v["publishWithDnsComposite"]["dnsApproval"],
            ),
        ] {
            let claims = unsigned(approval_val);
            let bytes = transcript(APPROVAL_DOMAIN, &claims);
            assert_eq!(
                URL_SAFE_NO_PAD.encode(
                    device
                        .sign_provider_action_approval_transcript(&bytes)
                        .unwrap()
                ),
                approval_val["deviceSignature"],
                "{name}"
            );
        }

        // Exact transcript byte match for primary approval
        assert_eq!(
            hex_of(&transcript(APPROVAL_DOMAIN, &unsigned(&v["approval"]))),
            v["bytes"]["approvalTranscript"]
        );

        // All 5 audit stages match vector signatures
        for key in [
            "approvalAudit",
            "claimAudit",
            "preflightRefusedAudit",
            "preflightSatisfiedAudit",
            "reconciledAudit",
        ] {
            let event = unsigned(&v[key]);
            assert_eq!(
                URL_SAFE_NO_PAD.encode(
                    device
                        .sign_device_audit_event_transcript(&transcript(AUDIT_DOMAIN, &event))
                        .unwrap()
                ),
                v[key]["deviceSignature"],
                "{key}"
            );
        }

        // Execution fact matches vector signature
        let fact_claims = unsigned(&v["fact"]);
        assert_eq!(
            URL_SAFE_NO_PAD.encode(
                device
                    .sign_execution_fact_transcript(&transcript(FACT_DOMAIN, &fact_claims))
                    .unwrap()
            ),
            v["fact"]["deviceSignature"]
        );
    }

    #[test]
    fn rejects_cross_role_cross_platform_cycle_and_tampered_evidence() {
        let device = identity();
        let v = vector();

        // Cross-role capability swap in approval
        let mut swapped_role = unsigned(&v["approval"]);
        swapped_role.insert("platform".into(), json!("cloudflare"));
        swapped_role.insert("actionKind".into(), json!("dns_zone_provision"));
        swapped_role.insert("capability".into(), json!("cloudflare:registrar:write"));
        assert!(
            device
                .sign_provider_action_approval_transcript(&transcript(
                    APPROVAL_DOMAIN,
                    &swapped_role
                ))
                .is_err()
        );

        // Self-referential parentItemId rejected
        let mut self_parent = unsigned(&v["dnsSwitchComposite"]["step2Approval"]);
        let item_id = self_parent["operationItemId"].clone();
        self_parent.insert("parentItemId".into(), item_id);
        assert!(
            device
                .sign_provider_action_approval_transcript(&transcript(
                    APPROVAL_DOMAIN,
                    &self_parent
                ))
                .is_err()
        );

        // Unpaired parentItemId / parentTermsDigest rejected
        let mut unpaired = unsigned(&v["dnsSwitchComposite"]["step2Approval"]);
        unpaired.insert("parentTermsDigest".into(), Value::Null);
        assert!(
            device
                .sign_provider_action_approval_transcript(&transcript(APPROVAL_DOMAIN, &unpaired))
                .is_err()
        );

        // Different device / key rejected
        let mut foreign_dev = unsigned(&v["approval"]);
        foreign_dev.insert("sourceDeviceId".into(), json!("device-99"));
        assert!(
            device
                .sign_provider_action_approval_transcript(&transcript(
                    APPROVAL_DOMAIN,
                    &foreign_dev
                ))
                .is_err()
        );

        // Unsorted or non-write requiredCapabilities in approvalAudit rejected
        let mut bad_caps = unsigned(&v["approvalAudit"]);
        bad_caps["payloadRedacted"]["requiredCapabilities"] =
            json!(["spaceship:registrar:write", "cloudflare:dns:write"]);
        rehash(&mut bad_caps);
        assert!(
            device
                .sign_device_audit_event_transcript(&transcript(AUDIT_DOMAIN, &bad_caps))
                .is_err()
        );

        let mut observe_cap = unsigned(&v["approvalAudit"]);
        observe_cap["payloadRedacted"]["requiredCapabilities"] =
            json!(["afternic:marketplace:observe"]);
        rehash(&mut observe_cap);
        assert!(
            device
                .sign_device_audit_event_transcript(&transcript(AUDIT_DOMAIN, &observe_cap))
                .is_err()
        );

        // Reconciled write capability or invalid outcome/reason pair rejected
        let mut write_reconcile = unsigned(&v["reconciledAudit"]);
        write_reconcile["payloadRedacted"]["capability"] = json!("afternic:marketplace:write");
        rehash(&mut write_reconcile);
        assert!(
            device
                .sign_device_audit_event_transcript(&transcript(AUDIT_DOMAIN, &write_reconcile))
                .is_err()
        );

        let mut bad_reason = unsigned(&v["reconciledAudit"]);
        bad_reason["payloadRedacted"]["reason"] = json!("still_present");
        rehash(&mut bad_reason);
        assert!(
            device
                .sign_device_audit_event_transcript(&transcript(AUDIT_DOMAIN, &bad_reason))
                .is_err()
        );

        // Fact platform/payload mismatch with embedded approval envelope rejected
        let mut mismatch_fact = unsigned(&v["fact"]);
        mismatch_fact["payloadRedacted"]["platform"] = json!("sedo");
        mismatch_fact["payloadRedacted"]["capability"] = json!("sedo:marketplace:write");
        assert!(
            device
                .sign_execution_fact_transcript(&transcript(FACT_DOMAIN, &mismatch_fact))
                .is_err()
        );

        // Legacy V1 domain rejected under V2
        let mut legacy = unsigned(&v["approval"]);
        assert!(
            device
                .sign_provider_action_approval_transcript(&transcript(
                    "GOODDEALER-AFTERNIC-DELIST-ITEM-APPROVAL-V1",
                    &legacy
                ))
                .is_err()
        );
        legacy.insert("sourceDeviceId".into(), json!("device-01"));
    }

    #[test]
    fn signs_new_dns_write_capabilities_and_rejects_mismatched_roles() {
        let device = identity();
        let v = vector();
        for (platform, action, cap) in [
            ("aliyun", "dns_zone_provision", "aliyun:dns:write"),
            ("aliyun", "dns_record_import", "aliyun:dns:write"),
            ("aliyun", "dns_verification_txt_publish", "aliyun:dns:write"),
            ("aliyun", "dns_zone_delete", "aliyun:dns:write"),
            (
                "godaddy",
                "dns_verification_txt_publish",
                "godaddy:dns:write",
            ),
            (
                "namecheap",
                "dns_verification_txt_publish",
                "namecheap:dns:write",
            ),
            ("ename", "dns_verification_txt_publish", "ename:dns:write"),
            (
                "ename",
                "registrar_nameserver_update",
                "ename:registrar:write",
            ),
            ("ename", "reprice_listing", "ename:marketplace:write"),
            ("ename", "delist_listing", "ename:marketplace:write"),
            ("22cn", "dns_verification_txt_publish", "22cn:dns:write"),
            (
                "22cn",
                "registrar_nameserver_update",
                "22cn:registrar:write",
            ),
            ("22cn", "reprice_listing", "22cn:marketplace:write"),
            (
                "spaceship",
                "dns_verification_txt_publish",
                "spaceship:dns:write",
            ),
        ] {
            let mut approval = unsigned(&v["approval"]);
            approval.insert("platform".into(), json!(platform));
            approval.insert("actionKind".into(), json!(action));
            approval.insert("capability".into(), json!(cap));
            assert!(
                device
                    .sign_provider_action_approval_transcript(&transcript(
                        APPROVAL_DOMAIN,
                        &approval
                    ))
                    .is_ok(),
                "{platform}:{action}:{cap}"
            );

            let mut bad_cap = approval.clone();
            let wrong_role = if action == "registrar_nameserver_update" {
                "dns"
            } else {
                "registrar"
            };
            bad_cap.insert(
                "capability".into(),
                json!(format!("{platform}:{wrong_role}:write")),
            );
            assert!(
                device
                    .sign_provider_action_approval_transcript(&transcript(
                        APPROVAL_DOMAIN,
                        &bad_cap
                    ))
                    .is_err()
            );
        }
        let mut dns_audit = unsigned(&v["approvalAudit"]);
        dns_audit["payloadRedacted"]["requiredCapabilities"] = json!([
            "22cn:dns:write",
            "aliyun:dns:write",
            "ename:dns:write",
            "godaddy:dns:write",
            "namecheap:dns:write",
            "spaceship:dns:write"
        ]);
        rehash(&mut dns_audit);
        assert!(
            device
                .sign_device_audit_event_transcript(&transcript(AUDIT_DOMAIN, &dns_audit))
                .is_ok()
        );
    }

    fn hex_of(bytes: &[u8]) -> String {
        use std::fmt::Write as _;
        bytes
            .iter()
            .fold(String::with_capacity(bytes.len() * 2), |mut out, b| {
                let _ = write!(out, "{b:02x}");
                out
            })
    }
}
