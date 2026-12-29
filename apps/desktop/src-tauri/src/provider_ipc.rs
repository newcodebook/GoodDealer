//! Bounded, duplicate-key-rejecting raw Provider command decoding.

use std::collections::HashSet;

use serde::Deserialize;
use serde::de::{DeserializeOwned, Deserializer, Error as _, MapAccess, SeqAccess, Visitor};
use serde_json::{Map, Value};
use tauri::ipc::InvokeBody;

/// Deserializes an explicit `"displayLabel"` string while preserving omission as `None` via
/// `#[serde(default)]` and rejecting explicit JSON `null`.
pub(crate) fn deserialize_optional_display_label<'de, D>(
    deserializer: D,
) -> Result<Option<String>, D::Error>
where
    D: Deserializer<'de>,
{
    String::deserialize(deserializer).map(Some)
}

const CONNECTION_LABEL_MAX_UTF16: usize = 120;

fn valid_connection_label(value: &str) -> bool {
    !value.is_empty()
        && value.encode_utf16().count() <= CONNECTION_LABEL_MAX_UTF16
        && !value.chars().any(|character| {
            character.is_control()
                || matches!(
                    character as u32,
                    0x00ad
                        | 0x0600..=0x0605
                        | 0x061c
                        | 0x06dd
                        | 0x070f
                        | 0x0890..=0x0891
                        | 0x08e2
                        | 0x180e
                        | 0x200b..=0x200f
                        | 0x202a..=0x202e
                        | 0x2060..=0x2064
                        | 0x2066..=0x206f
                        | 0xfeff
                        | 0xfff9..=0xfffb
                        | 0x110bd
                        | 0x110cd
                        | 0x13430..=0x1343f
                        | 0x1bca0..=0x1bca3
                        | 0x1d173..=0x1d17a
                        | 0xe0001
                        | 0xe0020..=0xe007f
                )
        })
}

pub(crate) fn resolve_display_label(label: Option<String>, default: &str) -> Result<String, ()> {
    match label {
        None => Ok(default.to_owned()),
        Some(value) if valid_connection_label(&value) => Ok(value),
        Some(_) => Err(()),
    }
}

pub(crate) fn is_provider_connection_uuid(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 36
        && bytes[14] == b'4'
        && matches!(bytes[19], b'8' | b'9' | b'a' | b'b')
        && bytes.iter().enumerate().all(|(index, byte)| {
            if matches!(index, 8 | 13 | 18 | 23) {
                *byte == b'-'
            } else {
                matches!(byte, b'0'..=b'9' | b'a'..=b'f')
            }
        })
}

pub(crate) fn validate_schema_version_v2(version: u8) -> Result<(), String> {
    if version == 2 {
        Ok(())
    } else {
        Err(input_rejected())
    }
}

pub(crate) fn validate_uuid_v4(value: &str) -> Result<(), String> {
    if is_provider_connection_uuid(value) {
        Ok(())
    } else {
        Err(input_rejected())
    }
}

pub(crate) fn validate_sha256_hex(value: &str) -> Result<(), String> {
    if value.len() == 64
        && value
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
    {
        Ok(())
    } else {
        Err(input_rejected())
    }
}

pub(crate) fn validate_domain_id(value: &str) -> Result<(), String> {
    if value.len() > 253 || value != value.to_ascii_lowercase() || !value.contains('.') {
        return Err(input_rejected());
    }
    if value.split('.').any(|label| {
        label.is_empty()
            || label.len() > 63
            || label.starts_with('-')
            || label.ends_with('-')
            || !label
                .bytes()
                .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
    }) {
        return Err(input_rejected());
    }
    Ok(())
}

pub(crate) fn decode_provider_body<T: DeserializeOwned>(
    body: &InvokeBody,
    maximum_wire_bytes: usize,
) -> Result<T, String> {
    let InvokeBody::Raw(wire) = body else {
        return Err(input_rejected());
    };
    if maximum_wire_bytes == 0 || !(1..=maximum_wire_bytes).contains(&wire.len()) {
        return Err(input_rejected());
    }
    let mut deserializer = serde_json::Deserializer::from_slice(wire);
    let value = deserializer
        .deserialize_any(UniqueValueVisitor)
        .map_err(|_| input_rejected())?;
    deserializer.end().map_err(|_| input_rejected())?;
    serde_json::from_value(value).map_err(|_| input_rejected())
}

struct UniqueValueVisitor;

impl<'de> Visitor<'de> for UniqueValueVisitor {
    type Value = Value;

    fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("bounded JSON without duplicate object keys")
    }

    fn visit_bool<E: serde::de::Error>(self, value: bool) -> Result<Self::Value, E> {
        Ok(Value::Bool(value))
    }

    fn visit_i64<E: serde::de::Error>(self, value: i64) -> Result<Self::Value, E> {
        Ok(Value::from(value))
    }

    fn visit_u64<E: serde::de::Error>(self, value: u64) -> Result<Self::Value, E> {
        Ok(Value::from(value))
    }

    fn visit_f64<E: serde::de::Error>(self, value: f64) -> Result<Self::Value, E> {
        serde_json::Number::from_f64(value)
            .map(Value::Number)
            .ok_or_else(|| E::custom("non-finite number"))
    }

    fn visit_str<E: serde::de::Error>(self, value: &str) -> Result<Self::Value, E> {
        Ok(Value::String(value.to_owned()))
    }

    fn visit_string<E: serde::de::Error>(self, value: String) -> Result<Self::Value, E> {
        Ok(Value::String(value))
    }

    fn visit_none<E: serde::de::Error>(self) -> Result<Self::Value, E> {
        Ok(Value::Null)
    }

    fn visit_unit<E: serde::de::Error>(self) -> Result<Self::Value, E> {
        Ok(Value::Null)
    }

    fn visit_some<D: Deserializer<'de>>(self, deserializer: D) -> Result<Self::Value, D::Error> {
        deserializer.deserialize_any(Self)
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut sequence: A) -> Result<Self::Value, A::Error> {
        let mut values = Vec::new();
        while let Some(value) = sequence.next_element_seed(UniqueValueSeed)? {
            values.push(value);
        }
        Ok(Value::Array(values))
    }

    fn visit_map<A: MapAccess<'de>>(self, mut object: A) -> Result<Self::Value, A::Error> {
        let mut values = Map::new();
        let mut keys = HashSet::new();
        while let Some(key) = object.next_key::<String>()? {
            if !keys.insert(key.clone()) {
                return Err(A::Error::custom("duplicate object key"));
            }
            let value = object.next_value_seed(UniqueValueSeed)?;
            values.insert(key, value);
        }
        Ok(Value::Object(values))
    }
}

struct UniqueValueSeed;

impl<'de> serde::de::DeserializeSeed<'de> for UniqueValueSeed {
    type Value = Value;

    fn deserialize<D: Deserializer<'de>>(self, deserializer: D) -> Result<Self::Value, D::Error> {
        deserializer.deserialize_any(UniqueValueVisitor)
    }
}

fn input_rejected() -> String {
    "PROVIDER_INPUT_REJECTED".to_owned()
}

#[cfg(test)]
mod tests {
    use serde::Deserialize;

    use super::*;

    #[derive(Debug, Deserialize, PartialEq, Eq)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct RequestFixture {
        schema_version: u8,
        connection_id: String,
    }

    #[derive(Debug, Deserialize, PartialEq, Eq)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct ObservationReadFixture {
        schema_version: u8,
        entity_id: String,
    }

    #[test]
    fn raw_provider_json_is_bounded_and_strict_before_deserialization() {
        let valid = br#"{"schemaVersion":1,"connectionId":"connection-1"}"#.to_vec();
        assert_eq!(
            decode_provider_body::<RequestFixture>(&InvokeBody::Raw(valid), 512).unwrap(),
            RequestFixture {
                schema_version: 1,
                connection_id: "connection-1".to_owned()
            }
        );
        for invalid in [
            br#"{"schemaVersion":1,"connectionId":"a","connectionId":"b"}"#.to_vec(),
            br#"{"schemaVersion":1,"connectionId":"a","generation":7}"#.to_vec(),
            br#"{"connectionId":"a"}"#.to_vec(),
            vec![b'x'; 513],
        ] {
            assert_eq!(
                decode_provider_body::<RequestFixture>(&InvokeBody::Raw(invalid), 512),
                Err("PROVIDER_INPUT_REJECTED".to_owned())
            );
        }
        assert_eq!(
            decode_provider_body::<RequestFixture>(
                &InvokeBody::Json(serde_json::json!({
                    "schemaVersion": 1, "connectionId": "connection-1"
                })),
                512
            ),
            Err("PROVIDER_INPUT_REJECTED".to_owned())
        );
    }

    #[test]
    fn provider_revoke_wire_rejects_missing_duplicate_unknown_and_wrong_flag_types() {
        #[derive(Debug, Deserialize, PartialEq, Eq)]
        #[serde(rename_all = "camelCase", deny_unknown_fields)]
        struct RevokeFixture {
            schema_version: u8,
            connection_id: String,
            purge_secret: bool,
        }

        let valid = r#"{"schemaVersion":2,"connectionId":"connection-1","purgeSecret":true}"#;
        assert!(
            decode_provider_body::<RevokeFixture>(&InvokeBody::Raw(valid.as_bytes().to_vec()), 512)
                .is_ok()
        );
        for wire in [
            r#"{"schemaVersion":2,"connectionId":"a"}"#,
            r#"{"schemaVersion":2,"connectionId":"a","purgeSecret":"yes"}"#,
            r#"{"schemaVersion":2,"connectionId":"a","purgeSecret":true,"purgeSecret":false}"#,
            r#"{"schemaVersion":2,"connectionId":"a","purgeSecret":true,"digest":"caller-slot"}"#,
        ] {
            assert_eq!(
                decode_provider_body::<RevokeFixture>(
                    &InvokeBody::Raw(wire.as_bytes().to_vec()),
                    512
                ),
                Err("PROVIDER_INPUT_REJECTED".to_owned())
            );
        }
    }

    #[test]
    fn observation_read_rejects_duplicate_unknown_oversize_and_json_body() {
        let valid = br#"{"schemaVersion":1,"entityId":"example.com"}"#.to_vec();
        assert!(
            decode_provider_body::<ObservationReadFixture>(&InvokeBody::Raw(valid), 1_024).is_ok()
        );
        for invalid in [
            br#"{"schemaVersion":1,"entityId":"a.com","entityId":"b.com"}"#.to_vec(),
            br#"{"schemaVersion":1,"entityId":"a.com","token":"secret"}"#.to_vec(),
            vec![b'x'; 1_025],
        ] {
            assert!(
                decode_provider_body::<ObservationReadFixture>(&InvokeBody::Raw(invalid), 1_024)
                    .is_err()
            );
        }
        assert!(
            decode_provider_body::<ObservationReadFixture>(
                &InvokeBody::Json(serde_json::json!({"schemaVersion":1,"entityId":"example.com"})),
                1_024
            )
            .is_err()
        );
    }

    #[test]
    fn optional_display_label_distinguishes_omitted_valid_null_and_invalid() {
        #[derive(Debug, Deserialize, PartialEq, Eq)]
        #[serde(rename_all = "camelCase", deny_unknown_fields)]
        struct LabelFixture {
            schema_version: u8,
            #[serde(default, deserialize_with = "deserialize_optional_display_label")]
            display_label: Option<String>,
        }

        let omitted = decode_provider_body::<LabelFixture>(
            &InvokeBody::Raw(br#"{"schemaVersion":1}"#.to_vec()),
            1_024,
        )
        .unwrap();
        assert_eq!(omitted.display_label, None);
        assert_eq!(
            resolve_display_label(omitted.display_label, "Porkbun"),
            Ok("Porkbun".to_owned())
        );

        let custom = decode_provider_body::<LabelFixture>(
            &InvokeBody::Raw(
                r#"{"schemaVersion":1,"displayLabel":"主力账号"}"#.as_bytes().to_vec(),
            ),
            1_024,
        )
        .unwrap();
        assert_eq!(
            resolve_display_label(custom.display_label, "Porkbun"),
            Ok("主力账号".to_owned())
        );

        assert!(
            decode_provider_body::<LabelFixture>(
                &InvokeBody::Raw(br#"{"schemaVersion":1,"displayLabel":null}"#.to_vec()),
                1_024,
            )
            .is_err()
        );
        for bad in ["", "bad\nline", "hide\u{200b}char", &"a".repeat(121)] {
            assert_eq!(
                resolve_display_label(Some(bad.to_owned()), "Porkbun"),
                Err(())
            );
        }
    }
}
