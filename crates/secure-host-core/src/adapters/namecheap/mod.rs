//! Namecheap official XML API adapter (`ADR-0036`): registrar inventory, nameserver delegation
//! read/update, DNS host record read, and lossless `setHosts` TXT verification writes.
//!
//! Security invariant: `ApiUser`, `ApiKey`, `UserName`, and `ClientIp` are transmitted strictly
//! inside a `Zeroizing` `POST /xml.response` form body — never in URL query strings.

mod xml_wire;

use gooddealer_local_storage::{
    DnsRecordScanItem, ProviderExecution, ProviderPlatform, RegistrarScanItem,
};
use reqwest::{Method, header};
use zeroize::Zeroizing;

use crate::adapters::http::{
    HttpClient, canonical_domain, canonical_nameservers, classify_standard_status,
    read_bounded_body,
};
use crate::adapters::traits::{
    AdapterContext, AdapterError, AdapterGuard, BoxFuture, DnsRecordReadAdapter,
    DnsVerificationTxtAdapter, NameserverUpdateReceipt, RegistrarInventoryAdapter,
    RegistrarNameserverAdapter, VerificationTxtSpec,
};
use crate::credentials::ProviderSecret;

use xml_wire::{
    DOMAIN_PAGE_SIZE, DomainListScan, HostsSnapshot, MAX_DOMAIN_PAGES, MAX_XML_BYTES,
    encode_form_body, normalize_namecheap_relative_owner, parse_dns_nameservers,
    parse_hosts_result, parse_set_custom_result, parse_set_hosts_result, plan_set_hosts_append_txt,
    project_host_records, split_namecheap_sld_tld,
};

const NAMECHEAP_ORIGIN: &str = "https://api.namecheap.com";
const USER_AGENT: &str = "GoodDealer/2.0";

struct NamecheapCreds<'a> {
    api_user: &'a str,
    api_key: &'a str,
    client_ip: &'a str,
}

fn extract_namecheap_secret(secret: &ProviderSecret) -> Result<NamecheapCreds<'_>, AdapterError> {
    match secret {
        ProviderSecret::Namecheap {
            api_user,
            api_key,
            client_ip,
        } => Ok(NamecheapCreds {
            api_user: api_user.as_str(),
            api_key: api_key.as_str(),
            client_ip: client_ip.as_str(),
        }),
        _ => Err(AdapterError::InputRejected),
    }
}

fn is_xml_content_type(headers: &header::HeaderMap) -> bool {
    let mut values = headers.get_all(header::CONTENT_TYPE).iter();
    let Some(ct) = values.next().and_then(|v| v.to_str().ok()) else {
        return false;
    };
    if values.next().is_some() {
        return false;
    }
    let mut parts = ct.split(';').map(str::trim);
    let media_ok = parts.next().is_some_and(|m| {
        m.eq_ignore_ascii_case("text/xml") || m.eq_ignore_ascii_case("application/xml")
    });
    media_ok
        && parts
            .next()
            .is_none_or(|p| p.eq_ignore_ascii_case("charset=utf-8"))
        && parts.next().is_none()
}

/// Official Namecheap XML API capability adapter (`https://api.namecheap.com/xml.response`).
#[derive(Clone)]
pub(crate) struct NamecheapAdapter {
    http: HttpClient,
}

impl NamecheapAdapter {
    /// Builds the production Namecheap adapter locked to `https://api.namecheap.com`.
    ///
    /// # Errors
    ///
    /// Returns [`AdapterError::Unavailable`] if TLS stack initialization fails.
    pub(crate) fn production() -> Result<Self, AdapterError> {
        Ok(Self {
            http: HttpClient::production(NAMECHEAP_ORIGIN, USER_AGENT)?,
        })
    }

    #[cfg(test)]
    pub(crate) fn with_test_origin(
        origin: &str,
        cert: reqwest::Certificate,
    ) -> Result<Self, AdapterError> {
        Ok(Self {
            http: HttpClient::with_custom_root(origin, cert, USER_AGENT)?,
        })
    }

    async fn send_xml_command(
        &self,
        command: &str,
        params: &[(&str, &str)],
        creds: &NamecheapCreds<'_>,
        mutation: bool,
        guard: &mut AdapterGuard<'_>,
    ) -> Result<Zeroizing<Vec<u8>>, AdapterError> {
        let mut pairs = Vec::with_capacity(5 + params.len());
        pairs.push(("ApiUser", creds.api_user));
        pairs.push(("ApiKey", creds.api_key));
        pairs.push(("UserName", creds.api_user));
        pairs.push(("ClientIp", creds.client_ip));
        pairs.push(("Command", command));
        pairs.extend_from_slice(params);

        let body = encode_form_body(&pairs);
        let request = self
            .http
            .inner()
            .request(Method::POST, self.http.url("/xml.response"))
            .header(
                header::CONTENT_TYPE,
                "application/x-www-form-urlencoded; charset=utf-8",
            )
            .body(body.as_str().to_owned())
            .build()
            .map_err(|_| AdapterError::InputRejected)?;

        let response = self.http.send_raw(request, mutation, guard).await?;
        classify_standard_status(response.status(), response.headers(), mutation)?;
        if !is_xml_content_type(response.headers()) {
            return Err(AdapterError::ProtocolRejected);
        }
        read_bounded_body(response, MAX_XML_BYTES, mutation, guard).await
    }

    async fn fetch_hosts_snapshot(
        &self,
        creds: &NamecheapCreds<'_>,
        zone: &str,
        guard: &mut AdapterGuard<'_>,
    ) -> Result<HostsSnapshot, AdapterError> {
        let (sld, tld) = split_namecheap_sld_tld(zone)?;
        let body = self
            .send_xml_command(
                "namecheap.domains.dns.getHosts",
                &[("SLD", sld), ("TLD", tld)],
                creds,
                false,
                guard,
            )
            .await?;
        parse_hosts_result(&body, zone)
    }
}

impl RegistrarInventoryAdapter for NamecheapAdapter {
    fn scan_registrations<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Vec<RegistrarScanItem>, AdapterError>> {
        Box::pin(async move {
            ctx.admit(
                ProviderPlatform::Namecheap,
                ProviderExecution::RegistrarObserve,
            )?;
            let creds = extract_namecheap_secret(secret)?;
            guard()?;

            let mut scan = DomainListScan::new();
            let page_size = DOMAIN_PAGE_SIZE.to_string();
            for _ in 1..=MAX_DOMAIN_PAGES {
                let page_str = scan.next_page().to_string();
                let body = self
                    .send_xml_command(
                        "namecheap.domains.getList",
                        &[
                            ("ListType", "ALL"),
                            ("Page", &page_str),
                            ("PageSize", &page_size),
                            ("SortBy", "NAME"),
                        ],
                        &creds,
                        false,
                        guard,
                    )
                    .await?;
                if scan.accept_page(&body)? {
                    return Ok(scan.into_items());
                }
            }
            Err(AdapterError::ProtocolRejected)
        })
    }
}

impl RegistrarNameserverAdapter for NamecheapAdapter {
    fn read_nameservers<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Vec<String>, AdapterError>> {
        Box::pin(async move {
            ctx.admit(
                ProviderPlatform::Namecheap,
                ProviderExecution::RegistrarNameserverRead,
            )?;
            let creds = extract_namecheap_secret(secret)?;
            let zone = canonical_domain(domain)?;
            let (sld, tld) = split_namecheap_sld_tld(&zone)?;
            guard()?;

            let body = self
                .send_xml_command(
                    "namecheap.domains.dns.getList",
                    &[("SLD", sld), ("TLD", tld)],
                    &creds,
                    false,
                    guard,
                )
                .await?;
            parse_dns_nameservers(&body, &zone)
        })
    }

    fn update_nameservers<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        nameservers: &'a [String],
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<NameserverUpdateReceipt, AdapterError>> {
        Box::pin(async move {
            ctx.admit(
                ProviderPlatform::Namecheap,
                ProviderExecution::RegistrarNameserverWrite,
            )?;
            let creds = extract_namecheap_secret(secret)?;
            let zone = canonical_domain(domain)?;
            let (sld, tld) = split_namecheap_sld_tld(&zone)?;
            let canonical_ns = canonical_nameservers(nameservers)?;
            if !(2..=12).contains(&canonical_ns.len()) {
                return Err(AdapterError::InputRejected);
            }
            let joined_ns = canonical_ns.join(",");
            guard()?;

            let body = self
                .send_xml_command(
                    "namecheap.domains.dns.setCustom",
                    &[("SLD", sld), ("TLD", tld), ("Nameservers", &joined_ns)],
                    &creds,
                    true,
                    guard,
                )
                .await?;
            parse_set_custom_result(&body, &zone)?;
            Ok(NameserverUpdateReceipt {
                nameservers: canonical_ns,
                provider_request_id: None,
                reconcile_required: true,
            })
        })
    }
}

impl DnsRecordReadAdapter for NamecheapAdapter {
    fn read_zone_records<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        _external_zone_id: Option<&'a str>,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Vec<DnsRecordScanItem>, AdapterError>> {
        Box::pin(async move {
            ctx.admit(ProviderPlatform::Namecheap, ProviderExecution::DnsObserve)?;
            let creds = extract_namecheap_secret(secret)?;
            let zone = canonical_domain(domain)?;
            guard()?;

            let snapshot = self.fetch_hosts_snapshot(&creds, &zone, guard).await?;
            Ok(project_host_records(&zone, &snapshot))
        })
    }
}

impl DnsVerificationTxtAdapter for NamecheapAdapter {
    fn read_verification_txt<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        owner_name_ascii: &'a str,
        _external_zone_id: Option<&'a str>,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Vec<VerificationTxtSpec>, AdapterError>> {
        Box::pin(async move {
            ctx.admit(ProviderPlatform::Namecheap, ProviderExecution::DnsObserve)?;
            let creds = extract_namecheap_secret(secret)?;
            let zone = canonical_domain(domain)?;
            let (full_owner, rel_owner) =
                normalize_namecheap_relative_owner(owner_name_ascii, &zone)?;
            guard()?;

            let snapshot = self.fetch_hosts_snapshot(&creds, &zone, guard).await?;
            let rows = snapshot
                .hosts
                .into_iter()
                .filter(|host| {
                    host.record_type == "TXT"
                        && host.is_active != Some(false)
                        && host.name.eq_ignore_ascii_case(&rel_owner)
                })
                .map(|host| VerificationTxtSpec {
                    owner_name_ascii: full_owner.clone(),
                    txt_value: host.address,
                })
                .collect();
            Ok(rows)
        })
    }

    fn create_verification_txt<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        record: &'a VerificationTxtSpec,
        _external_zone_id: Option<&'a str>,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<(), AdapterError>> {
        Box::pin(async move {
            ctx.admit(
                ProviderPlatform::Namecheap,
                ProviderExecution::DnsVerificationTxtWrite,
            )?;
            let creds = extract_namecheap_secret(secret)?;
            let zone = canonical_domain(domain)?;
            let (_, rel_owner) =
                normalize_namecheap_relative_owner(&record.owner_name_ascii, &zone)?;
            guard()?;

            let snapshot = self.fetch_hosts_snapshot(&creds, &zone, guard).await?;
            let Some(owned_params) =
                plan_set_hosts_append_txt(&zone, &snapshot, &rel_owner, &record.txt_value)?
            else {
                return Ok(());
            };
            let refs: Vec<(&str, &str)> = owned_params
                .iter()
                .map(|(k, v)| (k.as_str(), v.as_str()))
                .collect();
            let body = self
                .send_xml_command("namecheap.domains.dns.setHosts", &refs, &creds, true, guard)
                .await?;
            parse_set_hosts_result(&body, &zone)
        })
    }
}
