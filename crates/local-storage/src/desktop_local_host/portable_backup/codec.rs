//! Portable business backup framing. Recovery material is independent of installation identity,
//! database keys, authorization and Cloud.
//!
//! `GDBK\0V2\0` (`GDBK2-`) remains readable for backward compatibility.
//! `GDBK\0V3\0` (`GDBK3-`) adds domain-separated HKDF-SHA256 encryption for the optional
//! user-owned Provider credential vault frame (ADR-0037).

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use chacha20poly1305::{
    XChaCha20Poly1305, XNonce,
    aead::{AeadInOut, KeyInit},
};
use ring::hkdf;
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

const MAGIC_V2: &[u8; 8] = b"GDBK\0V2\0";
const MAGIC_V3: &[u8; 8] = b"GDBK\0V3\0";
const SUITE: u16 = 1;
const KDF_INFO_V2: &[u8] = b"GOODDEALER/GDBK-V2/PORTABLE-ARTIFACT";
const KDF_INFO_V3_BIZ: &[u8] = b"GOODDEALER/GDBK-V3/BUSINESS-PROJECTION";
const KDF_INFO_V3_VAULT: &[u8] = b"GOODDEALER/GDBK-V3/CREDENTIAL-VAULT";
const MATERIAL_PREFIX_V2: &[u8; 6] = b"GDBK2-";
const MATERIAL_PREFIX_V3: &[u8; 6] = b"GDBK3-";
pub(super) const MATERIAL_LENGTH: usize = MATERIAL_PREFIX_V3.len() + 43;
const HEADER_LEN_V2: usize = 8 + 2 + 8 + 32 + 16;
const HEADER_LEN_V3: usize = 8 + 2 + 8 + 4 + 32 + 16;
const TAG_LEN: usize = 16;
const FRAME_LEN: usize = 1024 * 1024;
pub(super) const MAX_PROJECTION_LEN: usize = 64 * FRAME_LEN;
pub(super) const MAX_VAULT_LEN: usize = 512 * 1024;
const MANIFEST_LEN_V2: usize = 8 + 2 + 32;
const MANIFEST_LEN_V3: usize = 8 + 2 + 32 + 32;
const VAULT_NONCE_SEQUENCE: u64 = u64::MAX;
const VAULT_AAD_SUFFIX: &[u8; 8] = b"VAULT\0\0\0";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct PortableArtifactRejected;

pub(super) struct RecoveryMaterial {
    version: u8,
    bytes: Zeroizing<[u8; 32]>,
}

impl RecoveryMaterial {
    pub(super) fn generate() -> Result<Self, PortableArtifactRejected> {
        Self::generate_version(3)
    }

    #[cfg(test)]
    fn generate_v2() -> Result<Self, PortableArtifactRejected> {
        Self::generate_version(2)
    }

    fn generate_version(version: u8) -> Result<Self, PortableArtifactRejected> {
        let mut bytes = Zeroizing::new([0; 32]);
        getrandom::fill(bytes.as_mut()).map_err(|_| PortableArtifactRejected)?;
        Ok(Self { version, bytes })
    }

    pub(super) fn parse(input: &[u8]) -> Result<Self, PortableArtifactRejected> {
        if input.len() != MATERIAL_LENGTH {
            return Err(PortableArtifactRejected);
        }
        let version = if input.starts_with(MATERIAL_PREFIX_V3) {
            3
        } else if input.starts_with(MATERIAL_PREFIX_V2) {
            2
        } else {
            return Err(PortableArtifactRejected);
        };
        // Some base64 decoders require room for a 33rd estimated byte even for this exact input.
        let mut decoded = Zeroizing::new([0; 33]);
        if URL_SAFE_NO_PAD
            .decode_slice(&input[6..], decoded.as_mut())
            .map_err(|_| PortableArtifactRejected)?
            != 32
        {
            return Err(PortableArtifactRejected);
        }
        let mut bytes = Zeroizing::new([0; 32]);
        bytes.copy_from_slice(&decoded[..32]);
        if Self::encode_material(version, &bytes)?.as_slice() != input {
            return Err(PortableArtifactRejected);
        }
        Ok(Self { version, bytes })
    }

    pub(super) fn encode(
        &self,
    ) -> Result<Zeroizing<[u8; MATERIAL_LENGTH]>, PortableArtifactRejected> {
        Self::encode_material(self.version, &self.bytes)
    }

    fn encode_material(
        version: u8,
        material: &[u8; 32],
    ) -> Result<Zeroizing<[u8; MATERIAL_LENGTH]>, PortableArtifactRejected> {
        let prefix = match version {
            2 => MATERIAL_PREFIX_V2,
            3 => MATERIAL_PREFIX_V3,
            _ => return Err(PortableArtifactRejected),
        };
        let mut output = Zeroizing::new([0; MATERIAL_LENGTH]);
        output[..prefix.len()].copy_from_slice(prefix);
        if URL_SAFE_NO_PAD
            .encode_slice(material, &mut output[prefix.len()..])
            .map_err(|_| PortableArtifactRejected)?
            != MATERIAL_LENGTH - prefix.len()
        {
            return Err(PortableArtifactRejected);
        }
        Ok(output)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Manifest {
    pub created_at: u64,
    pub allowlist_version: u16,
    pub projection_digest: [u8; 32],
}

pub(super) struct OpenedArtifact {
    pub manifest: Manifest,
    projection: Zeroizing<Vec<u8>>,
    vault: Option<Zeroizing<Vec<u8>>>,
}

impl OpenedArtifact {
    pub(super) fn frames(&self) -> impl Iterator<Item = &[u8]> {
        projection_frames(&self.projection)
    }

    pub(super) fn authenticated_projection(&self) -> &[u8] {
        self.projection.as_slice()
    }

    pub(super) fn vault(&self) -> Option<&[u8]> {
        self.vault.as_deref().map(Vec::as_slice)
    }
}

pub(super) fn projection_frames(projection: &[u8]) -> impl Iterator<Item = &[u8]> {
    projection.chunks(FRAME_LEN)
}

#[cfg(test)]
pub(super) fn seal_v2(
    material: &RecoveryMaterial,
    manifest: Manifest,
    frames: &[&[u8]],
) -> Result<Vec<u8>, PortableArtifactRejected> {
    if material.version != 2 {
        return Err(PortableArtifactRejected);
    }
    let projection_len = validate_projection_frames(frames)?;
    let mut header = [0; HEADER_LEN_V2];
    header[..8].copy_from_slice(MAGIC_V2);
    header[8..10].copy_from_slice(&SUITE.to_be_bytes());
    let length = u64::try_from(projection_len).map_err(|_| PortableArtifactRejected)?;
    header[10..18].copy_from_slice(&length.to_be_bytes());
    getrandom::fill(&mut header[18..]).map_err(|_| PortableArtifactRejected)?;
    let cipher = derive_cipher(material, &header[18..50], KDF_INFO_V2)?;
    let mut output = Vec::with_capacity(artifact_len_v2(projection_len));
    output.extend_from_slice(&header);
    let mut meta = Zeroizing::new([0; MANIFEST_LEN_V2]);
    meta[..8].copy_from_slice(&manifest.created_at.to_be_bytes());
    meta[8..10].copy_from_slice(&manifest.allowlist_version.to_be_bytes());
    meta[10..].copy_from_slice(&manifest.projection_digest);
    let nonce_prefix: &[u8; 16] = header[50..]
        .try_into()
        .map_err(|_| PortableArtifactRejected)?;
    append_frame(&mut output, &cipher, &header, nonce_prefix, 0, &meta[..])?;
    for (index, frame) in frames.iter().enumerate() {
        append_frame(
            &mut output,
            &cipher,
            &header,
            nonce_prefix,
            sequence(index)?,
            frame,
        )?;
    }
    Ok(output)
}

pub(super) fn seal_v3(
    material: &RecoveryMaterial,
    manifest: Manifest,
    frames: &[&[u8]],
    vault: Option<&[u8]>,
) -> Result<Vec<u8>, PortableArtifactRejected> {
    if material.version != 3 {
        return Err(PortableArtifactRejected);
    }
    let projection_len = validate_projection_frames(frames)?;
    let vault_bytes = match vault {
        Some(bytes) => {
            if bytes.is_empty() || bytes.len() > MAX_VAULT_LEN {
                return Err(PortableArtifactRejected);
            }
            Some(bytes)
        }
        None => None,
    };
    let vault_len = vault_bytes.map_or(0, <[u8]>::len);
    let vault_digest: [u8; 32] = match vault_bytes {
        Some(bytes) => Sha256::digest(bytes).into(),
        None => [0; 32],
    };

    let mut header = [0; HEADER_LEN_V3];
    header[..8].copy_from_slice(MAGIC_V3);
    header[8..10].copy_from_slice(&SUITE.to_be_bytes());
    let p_len = u64::try_from(projection_len).map_err(|_| PortableArtifactRejected)?;
    let v_len = u32::try_from(vault_len).map_err(|_| PortableArtifactRejected)?;
    header[10..18].copy_from_slice(&p_len.to_be_bytes());
    header[18..22].copy_from_slice(&v_len.to_be_bytes());
    getrandom::fill(&mut header[22..]).map_err(|_| PortableArtifactRejected)?;

    let salt = &header[22..54];
    let nonce_prefix: &[u8; 16] = header[54..]
        .try_into()
        .map_err(|_| PortableArtifactRejected)?;
    let biz_cipher = derive_cipher(material, salt, KDF_INFO_V3_BIZ)?;
    let mut output = Vec::with_capacity(artifact_len_v3(projection_len, vault_len));
    output.extend_from_slice(&header);

    let mut meta = Zeroizing::new([0; MANIFEST_LEN_V3]);
    meta[..8].copy_from_slice(&manifest.created_at.to_be_bytes());
    meta[8..10].copy_from_slice(&manifest.allowlist_version.to_be_bytes());
    meta[10..42].copy_from_slice(&manifest.projection_digest);
    meta[42..74].copy_from_slice(&vault_digest);
    append_frame(
        &mut output,
        &biz_cipher,
        &header,
        nonce_prefix,
        0,
        &meta[..],
    )?;
    for (index, frame) in frames.iter().enumerate() {
        append_frame(
            &mut output,
            &biz_cipher,
            &header,
            nonce_prefix,
            sequence(index)?,
            frame,
        )?;
    }
    if let Some(bytes) = vault_bytes {
        let vault_cipher = derive_cipher(material, salt, KDF_INFO_V3_VAULT)?;
        append_vault_frame(&mut output, &vault_cipher, &header, nonce_prefix, bytes)?;
    }
    Ok(output)
}

pub(super) fn open(
    material: &RecoveryMaterial,
    bytes: &[u8],
) -> Result<OpenedArtifact, PortableArtifactRejected> {
    if bytes.starts_with(MAGIC_V3) {
        if material.version != 3 {
            return Err(PortableArtifactRejected);
        }
        open_v3(material, bytes)
    } else if bytes.starts_with(MAGIC_V2) {
        if material.version != 2 {
            return Err(PortableArtifactRejected);
        }
        open_v2(material, bytes)
    } else {
        Err(PortableArtifactRejected)
    }
}

fn open_v2(
    material: &RecoveryMaterial,
    bytes: &[u8],
) -> Result<OpenedArtifact, PortableArtifactRejected> {
    let (header, ciphertext) = bytes
        .split_first_chunk::<HEADER_LEN_V2>()
        .ok_or(PortableArtifactRejected)?;
    if &header[..8] != MAGIC_V2 || header[8..10] != SUITE.to_be_bytes() {
        return Err(PortableArtifactRejected);
    }
    let length = u64::from_be_bytes(
        header[10..18]
            .try_into()
            .map_err(|_| PortableArtifactRejected)?,
    );
    let length = usize::try_from(length).map_err(|_| PortableArtifactRejected)?;
    if !(1..=MAX_PROJECTION_LEN).contains(&length) || bytes.len() != artifact_len_v2(length) {
        return Err(PortableArtifactRejected);
    }
    let (meta_wire, data_wire) = ciphertext.split_at(MANIFEST_LEN_V2 + TAG_LEN);
    let cipher = derive_cipher(material, &header[18..50], KDF_INFO_V2)?;
    let nonce_prefix: &[u8; 16] = header[50..]
        .try_into()
        .map_err(|_| PortableArtifactRejected)?;
    let mut meta = Zeroizing::new([0; MANIFEST_LEN_V2]);
    open_frame(&mut meta[..], &cipher, header, nonce_prefix, 0, meta_wire)?;
    let manifest = Manifest {
        created_at: u64::from_be_bytes(meta[..8].try_into().map_err(|_| PortableArtifactRejected)?),
        allowlist_version: u16::from_be_bytes(
            meta[8..10]
                .try_into()
                .map_err(|_| PortableArtifactRejected)?,
        ),
        projection_digest: meta[10..]
            .try_into()
            .map_err(|_| PortableArtifactRejected)?,
    };
    let mut projection = Zeroizing::new(vec![0; length]);
    for (index, (frame, encrypted)) in projection
        .chunks_mut(FRAME_LEN)
        .zip(data_wire.chunks(FRAME_LEN + TAG_LEN))
        .enumerate()
    {
        open_frame(
            frame,
            &cipher,
            header,
            nonce_prefix,
            sequence(index)?,
            encrypted,
        )?;
    }
    Ok(OpenedArtifact {
        manifest,
        projection,
        vault: None,
    })
}

fn open_v3(
    material: &RecoveryMaterial,
    bytes: &[u8],
) -> Result<OpenedArtifact, PortableArtifactRejected> {
    let (header, ciphertext) = bytes
        .split_first_chunk::<HEADER_LEN_V3>()
        .ok_or(PortableArtifactRejected)?;
    if &header[..8] != MAGIC_V3 || header[8..10] != SUITE.to_be_bytes() {
        return Err(PortableArtifactRejected);
    }
    let projection_len = u64::from_be_bytes(
        header[10..18]
            .try_into()
            .map_err(|_| PortableArtifactRejected)?,
    );
    let projection_len = usize::try_from(projection_len).map_err(|_| PortableArtifactRejected)?;
    let vault_len = u32::from_be_bytes(
        header[18..22]
            .try_into()
            .map_err(|_| PortableArtifactRejected)?,
    ) as usize;
    if !(1..=MAX_PROJECTION_LEN).contains(&projection_len)
        || vault_len > MAX_VAULT_LEN
        || bytes.len() != artifact_len_v3(projection_len, vault_len)
    {
        return Err(PortableArtifactRejected);
    }
    let salt = &header[22..54];
    let nonce_prefix: &[u8; 16] = header[54..]
        .try_into()
        .map_err(|_| PortableArtifactRejected)?;
    let (meta_wire, rest) = ciphertext.split_at(MANIFEST_LEN_V3 + TAG_LEN);
    let biz_data_wire_len = projection_len + projection_len.div_ceil(FRAME_LEN) * TAG_LEN;
    let (data_wire, vault_wire) = rest.split_at(biz_data_wire_len);

    let biz_cipher = derive_cipher(material, salt, KDF_INFO_V3_BIZ)?;
    let mut meta = Zeroizing::new([0; MANIFEST_LEN_V3]);
    open_frame(
        &mut meta[..],
        &biz_cipher,
        header,
        nonce_prefix,
        0,
        meta_wire,
    )?;
    let manifest = Manifest {
        created_at: u64::from_be_bytes(meta[..8].try_into().map_err(|_| PortableArtifactRejected)?),
        allowlist_version: u16::from_be_bytes(
            meta[8..10]
                .try_into()
                .map_err(|_| PortableArtifactRejected)?,
        ),
        projection_digest: meta[10..42]
            .try_into()
            .map_err(|_| PortableArtifactRejected)?,
    };
    let expected_vault_digest: [u8; 32] = meta[42..74]
        .try_into()
        .map_err(|_| PortableArtifactRejected)?;
    if vault_len == 0 && expected_vault_digest != [0; 32] {
        return Err(PortableArtifactRejected);
    }

    let mut projection = Zeroizing::new(vec![0; projection_len]);
    for (index, (frame, encrypted)) in projection
        .chunks_mut(FRAME_LEN)
        .zip(data_wire.chunks(FRAME_LEN + TAG_LEN))
        .enumerate()
    {
        open_frame(
            frame,
            &biz_cipher,
            header,
            nonce_prefix,
            sequence(index)?,
            encrypted,
        )?;
    }

    let vault = if vault_len > 0 {
        let vault_cipher = derive_cipher(material, salt, KDF_INFO_V3_VAULT)?;
        let mut vault_plain = Zeroizing::new(vec![0; vault_len]);
        open_vault_frame(
            &mut vault_plain,
            &vault_cipher,
            header,
            nonce_prefix,
            vault_wire,
        )?;
        let actual_digest: [u8; 32] = Sha256::digest(vault_plain.as_slice()).into();
        if actual_digest != expected_vault_digest {
            return Err(PortableArtifactRejected);
        }
        Some(vault_plain)
    } else {
        if !vault_wire.is_empty() {
            return Err(PortableArtifactRejected);
        }
        None
    };

    Ok(OpenedArtifact {
        manifest,
        projection,
        vault,
    })
}

pub(super) fn max_artifact_len() -> usize {
    artifact_len_v3(MAX_PROJECTION_LEN, MAX_VAULT_LEN)
}

#[cfg(test)]
pub(super) fn artifact_len_v2(plaintext_len: usize) -> usize {
    HEADER_LEN_V2
        + MANIFEST_LEN_V2
        + TAG_LEN
        + plaintext_len
        + plaintext_len.div_ceil(FRAME_LEN) * TAG_LEN
}

#[cfg(not(test))]
fn artifact_len_v2(plaintext_len: usize) -> usize {
    HEADER_LEN_V2
        + MANIFEST_LEN_V2
        + TAG_LEN
        + plaintext_len
        + plaintext_len.div_ceil(FRAME_LEN) * TAG_LEN
}

pub(super) fn artifact_len_v3(plaintext_len: usize, vault_len: usize) -> usize {
    let vault_wire = if vault_len > 0 {
        vault_len + TAG_LEN
    } else {
        0
    };
    HEADER_LEN_V3
        + MANIFEST_LEN_V3
        + TAG_LEN
        + plaintext_len
        + plaintext_len.div_ceil(FRAME_LEN) * TAG_LEN
        + vault_wire
}

fn validate_projection_frames(frames: &[&[u8]]) -> Result<usize, PortableArtifactRejected> {
    let (last, prefix) = frames.split_last().ok_or(PortableArtifactRejected)?;
    if !(1..=FRAME_LEN).contains(&last.len())
        || prefix.len() >= MAX_PROJECTION_LEN / FRAME_LEN
        || prefix.iter().any(|frame| frame.len() != FRAME_LEN)
    {
        return Err(PortableArtifactRejected);
    }
    Ok(prefix.len() * FRAME_LEN + last.len())
}

fn derive_cipher(
    material: &RecoveryMaterial,
    salt_bytes: &[u8],
    info_label: &[u8],
) -> Result<XChaCha20Poly1305, PortableArtifactRejected> {
    let salt = hkdf::Salt::new(hkdf::HKDF_SHA256, salt_bytes);
    let extracted = salt.extract(material.bytes.as_slice());
    let info = [info_label];
    let mut key = Zeroizing::new([0; 32]);
    extracted
        .expand(&info, hkdf::HKDF_SHA256)
        .map_err(|_| PortableArtifactRejected)?
        .fill(key.as_mut())
        .map_err(|_| PortableArtifactRejected)?;
    XChaCha20Poly1305::new_from_slice(key.as_slice()).map_err(|_| PortableArtifactRejected)
}

fn sequence(index: usize) -> Result<u64, PortableArtifactRejected> {
    let seq = u64::try_from(index + 1).map_err(|_| PortableArtifactRejected)?;
    if seq == VAULT_NONCE_SEQUENCE {
        return Err(PortableArtifactRejected);
    }
    Ok(seq)
}

fn nonce_and_aad(
    header: &[u8],
    nonce_prefix: &[u8; 16],
    sequence_bytes: [u8; 8],
) -> (XNonce, Vec<u8>) {
    let mut nonce = [0; 24];
    nonce[..16].copy_from_slice(nonce_prefix);
    nonce[16..].copy_from_slice(&sequence_bytes);
    let mut aad = Vec::with_capacity(header.len() + 8);
    aad.extend_from_slice(header);
    aad.extend_from_slice(&sequence_bytes);
    (XNonce::from(nonce), aad)
}

fn append_frame(
    output: &mut Vec<u8>,
    cipher: &XChaCha20Poly1305,
    header: &[u8],
    nonce_prefix: &[u8; 16],
    sequence: u64,
    plaintext: &[u8],
) -> Result<(), PortableArtifactRejected> {
    let (nonce, aad) = nonce_and_aad(header, nonce_prefix, sequence.to_be_bytes());
    let mut frame = Zeroizing::new(vec![0; plaintext.len()]);
    frame.copy_from_slice(plaintext);
    let tag = cipher
        .encrypt_inout_detached(&nonce, &aad, frame.as_mut_slice().into())
        .map_err(|_| PortableArtifactRejected)?;
    output.extend_from_slice(&frame);
    output.extend_from_slice(&tag);
    Ok(())
}

fn open_frame(
    output: &mut [u8],
    cipher: &XChaCha20Poly1305,
    header: &[u8],
    nonce_prefix: &[u8; 16],
    sequence: u64,
    encrypted: &[u8],
) -> Result<(), PortableArtifactRejected> {
    let (ciphertext, tag) = encrypted.split_at(output.len());
    let tag: &[u8; TAG_LEN] = tag.try_into().map_err(|_| PortableArtifactRejected)?;
    output.copy_from_slice(ciphertext);
    let (nonce, aad) = nonce_and_aad(header, nonce_prefix, sequence.to_be_bytes());
    cipher
        .decrypt_inout_detached(&nonce, &aad, output.into(), tag.into())
        .map_err(|_| PortableArtifactRejected)
}

fn append_vault_frame(
    output: &mut Vec<u8>,
    cipher: &XChaCha20Poly1305,
    header: &[u8],
    nonce_prefix: &[u8; 16],
    plaintext: &[u8],
) -> Result<(), PortableArtifactRejected> {
    let mut nonce = [0; 24];
    nonce[..16].copy_from_slice(nonce_prefix);
    nonce[16..].copy_from_slice(&VAULT_NONCE_SEQUENCE.to_be_bytes());
    let mut aad = Vec::with_capacity(header.len() + VAULT_AAD_SUFFIX.len());
    aad.extend_from_slice(header);
    aad.extend_from_slice(VAULT_AAD_SUFFIX);
    let mut frame = Zeroizing::new(vec![0; plaintext.len()]);
    frame.copy_from_slice(plaintext);
    let tag = cipher
        .encrypt_inout_detached(&XNonce::from(nonce), &aad, frame.as_mut_slice().into())
        .map_err(|_| PortableArtifactRejected)?;
    output.extend_from_slice(&frame);
    output.extend_from_slice(&tag);
    Ok(())
}

fn open_vault_frame(
    output: &mut [u8],
    cipher: &XChaCha20Poly1305,
    header: &[u8],
    nonce_prefix: &[u8; 16],
    encrypted: &[u8],
) -> Result<(), PortableArtifactRejected> {
    let (ciphertext, tag) = encrypted.split_at(output.len());
    let tag: &[u8; TAG_LEN] = tag.try_into().map_err(|_| PortableArtifactRejected)?;
    output.copy_from_slice(ciphertext);
    let mut nonce = [0; 24];
    nonce[..16].copy_from_slice(nonce_prefix);
    nonce[16..].copy_from_slice(&VAULT_NONCE_SEQUENCE.to_be_bytes());
    let mut aad = Vec::with_capacity(header.len() + VAULT_AAD_SUFFIX.len());
    aad.extend_from_slice(header);
    aad.extend_from_slice(VAULT_AAD_SUFFIX);
    cipher
        .decrypt_inout_detached(&XNonce::from(nonce), &aad, output.into(), tag.into())
        .map_err(|_| PortableArtifactRejected)
}

#[cfg(test)]
mod tests {
    use super::*;

    const MANIFEST: Manifest = Manifest {
        created_at: 1,
        allowlist_version: 1,
        projection_digest: [0x27; 32],
    };

    #[test]
    fn v2_backward_compatibility_and_cross_version_rejection() {
        let m2 = RecoveryMaterial::generate_v2().unwrap();
        let m2_bytes = m2.encode().unwrap();
        assert!(m2_bytes.starts_with(b"GDBK2-"));
        let frames = [b"legacy v2 projection".as_slice()];
        let v2_artifact = seal_v2(&m2, MANIFEST, &frames).unwrap();
        let opened = open(
            &RecoveryMaterial::parse(&m2_bytes[..]).unwrap(),
            &v2_artifact,
        )
        .unwrap();
        assert_eq!(opened.manifest, MANIFEST);
        assert!(opened.vault().is_none());
        assert!(opened.frames().eq(frames));

        let m3 = RecoveryMaterial::generate().unwrap();
        assert!(m3.encode().unwrap().starts_with(b"GDBK3-"));
        let v3_artifact = seal_v3(&m3, MANIFEST, &frames, None).unwrap();
        // Cross-version material/artifact combinations must always fail closed.
        assert!(open(&m3, &v2_artifact).is_err());
        assert!(open(&m2, &v3_artifact).is_err());
    }

    #[test]
    fn v3_round_trips_with_and_without_vault_and_hides_plaintext() {
        let material = RecoveryMaterial::generate().unwrap();
        let secret = material.encode().unwrap();
        let frames = [b"native encrypted business projection".as_slice()];
        let vault_plain = br#"{"schemaVersion":1,"secret":"SUPER-SECRET-API-KEY"}"#;

        let without_vault = seal_v3(&material, MANIFEST, &frames, None).unwrap();
        let opened_empty = open(&material, &without_vault).unwrap();
        assert!(opened_empty.vault().is_none());
        assert!(opened_empty.frames().eq(frames));

        let with_vault = seal_v3(&material, MANIFEST, &frames, Some(vault_plain)).unwrap();
        let repeat = seal_v3(&material, MANIFEST, &frames, Some(vault_plain)).unwrap();
        assert_ne!(with_vault, repeat);
        assert!(!with_vault.windows(frames[0].len()).any(|w| w == frames[0]));
        assert!(
            !with_vault
                .windows(b"SUPER-SECRET-API-KEY".len())
                .any(|w| w == b"SUPER-SECRET-API-KEY")
        );

        let restored = RecoveryMaterial::parse(&secret[..]).unwrap();
        let opened = open(&restored, &with_vault).unwrap();
        assert_eq!(opened.manifest, MANIFEST);
        assert!(opened.frames().eq(frames));
        assert_eq!(opened.vault(), Some(vault_plain.as_slice()));
        assert!(open(&RecoveryMaterial::generate().unwrap(), &with_vault).is_err());
    }

    #[test]
    fn v3_rejects_header_changes_vault_tampering_truncation_trailing_and_swaps() {
        let material = RecoveryMaterial::generate().unwrap();
        let first = vec![1; FRAME_LEN];
        let second = vec![2; FRAME_LEN];
        let vault_plain = b"vault-plaintext-canary";
        let mut artifact =
            seal_v3(&material, MANIFEST, &[&first, &second], Some(vault_plain)).unwrap();

        for index in [
            0,
            8,
            10,
            18,
            22,
            54,
            HEADER_LEN_V3,
            artifact.len() - 1,
            artifact.len() - TAG_LEN - 1,
        ] {
            artifact[index] ^= 1;
            assert!(
                open(&material, &artifact).is_err(),
                "index {index} must fail"
            );
            artifact[index] ^= 1;
        }
        assert!(open(&material, &artifact[..artifact.len() - 1]).is_err());
        artifact.push(0);
        assert!(open(&material, &artifact).is_err());
        artifact.pop();
        let data_start = HEADER_LEN_V3 + MANIFEST_LEN_V3 + TAG_LEN;
        let data_end = data_start + 2 * (FRAME_LEN + TAG_LEN);
        artifact[data_start..data_end].rotate_left(FRAME_LEN + TAG_LEN);
        assert!(open(&material, &artifact).is_err());
        assert!(seal_v3(&material, MANIFEST, &[b"short"], Some(b"")).is_err());
    }
}
