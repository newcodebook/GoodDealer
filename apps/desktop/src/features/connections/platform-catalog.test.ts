import { getPresentationCopy } from "@gooddealer/i18n";
import { describe, expect, it } from "vitest";

import { catalogEntryForPlatform, launchPlatformCatalog } from "./platform-catalog";

const locales = ["en-US", "zh-CN"] as const;
const permissionName = /\b(?:domains\.[a-z]+|domain|alidns):[A-Za-z]+/g;

describe("platform catalog permissions", () => {
  it("lists the GoDaddy scopes behind the adapter's Domains v3 calls", () => {
    expect(catalogEntryForPlatform("godaddy").minimalScopes).toEqual([
      "domains.domain:read", // GET domain-names, GET domain-names/{domain}
      "domains.dns:update", // GET and POST zones/{zone}/dns-records
      "domains.nameserver:update", // PUT domain-names/{domain}/nameservers
    ]);
  });

  it("lists the Alibaba Cloud RAM actions behind the adapter's Domain and Alidns calls", () => {
    expect(catalogEntryForPlatform("aliyun").minimalScopes).toEqual([
      "domain:QueryCommonInfo", // QueryDomainList, QueryDomainByDomainName
      "domain:DnsModification", // SaveBatchTaskForModifyingDomainDns
      "domain:QueryDomainTask", // QueryTaskDetailList
      "alidns:DescribeDomains",
      "alidns:DescribeDomainInfo",
      "alidns:DescribeDomainRecords",
      "alidns:AddDomain",
      "alidns:AddDomainRecord",
    ]);
  });

  it("lists the Porkbun permissions behind the adapter's v3 calls", () => {
    expect(catalogEntryForPlatform("porkbun").minimalScopes).toEqual([
      "read", // domain/listAll, domain/getNs, dns/retrieve
      "dns", // dns/create
      "domains", // domain/updateNs
    ]);
  });

  it("never lists a retired or misspelled permission name on any platform", () => {
    const listed = launchPlatformCatalog.flatMap((entry) => entry.minimalScopes);
    expect(listed).not.toContain("domains.domain:update");
    expect(listed).not.toContain("domain:ModifyDomainDNS");
    // API operation name, not a RAM action.
    expect(listed).not.toContain("domain:SaveBatchTaskForModifyingDomainDns");
  });

  it.each(locales)("keeps the %s connection notes in step with the listed permissions", (locale) => {
    const copy = getPresentationCopy(locale, "settings");
    const godaddy = catalogEntryForPlatform("godaddy");
    // This note says "select only", so it has to name the complete list.
    expect(copy[godaddy.caveatKey].match(permissionName)).toEqual(godaddy.minimalScopes);

    const porkbun = catalogEntryForPlatform("porkbun");
    for (const name of porkbun.minimalScopes) {
      expect(copy[porkbun.caveatKey]).toMatch(new RegExp(`\\b${name}\\b`));
    }

    const aliyun = catalogEntryForPlatform("aliyun");
    for (const name of copy[aliyun.caveatKey].match(permissionName) ?? []) {
      expect(aliyun.minimalScopes).toContain(name);
    }
  });
});
