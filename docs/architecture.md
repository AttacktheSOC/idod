# Architecture: Civil Society Threat Intel Aggregator

Status: draft for sign-off. No code exists yet.

The pipeline collects threat intelligence that publishers have already made public about attacks on NGOs and human rights defenders. It turns that into one consistent dataset and publishes it as STIX 2.1, JSON, CSV, Sigma and YARA. `CLAUDE.md` holds the rules. This document explains how the design meets them.

Statements marked **[confirm]** are assumptions that need checking against the real source or specification before code depends on them. No source file layout has been verified here.

The main design choices are:

- A record can only reach a feed by passing a safety gate, and exporters accept nothing but gated records.
- Confidence (was this malicious?) and currency (is it still useful for alerting?) are separate numbers.
- Prose is never mined automatically. A person transcribes it or the pipeline links to it.
- There is no language model, no DNS lookup and no contact with any indicator anywhere in the pipeline.

```
sources.toml -> fetch -> connector -> refang + canonicalize -> safety gate -> merge -> score
                                                                 |              |
                                                           held (local only)   data/store.json
                                                                                |
                                                 human-reviewed PR -> merge -> exporters -> feeds
```

## 1. Directory layout

This assumes a standalone repository.

```
pyproject.toml            uv.lock
config/
  sources.toml            publisher, URL, parser name, license, limits
  curated/*.toml          hand-transcribed records from prose reports
  approvals.toml          IDs a person has cleared, plus reviewed titles
  suppressions.toml       IDs withdrawn by us, with a reason code
  context/                vendored shared-hosting and benign lists, with their licenses
  attack/                 compact index built from pinned ATT&CK bundles
schemas/                  published JSON Schemas for our JSON and CSV outputs
src/cstia/
  cli.py                  ingest, review, build, validate
  core/
    models.py             Pydantic models in section 3
    canonical.py          refang, defang, normalize
    ids.py                deterministic IDs
    fetch.py              the only module allowed to use the network
    safety.py             the gate
    merge.py   score.py   attack.py   store.py
  connectors/
    base.py               protocol only
    stix_bundle.py  csv_file.py  text_list.py  openioc.py  misp.py  curated.py
  exporters/
    base.py               protocol only
    stix21.py  json_feed.py  csv_feed.py  sigma.py  yara.py
tests/                    unit/ contract/ golden/ security/ fixtures/
data/store.json           committed dataset, defanged
.github/workflows/        ingest.yml, validate.yml, publish.yml
dist/                     built feeds, not committed
```

`core/` is built first and then frozen. After that, each connector and each exporter is one file with one builder. Modules are found by scanning their own package, so adding one doesn't mean editing a shared registry or `__init__.py`. Connectors never import exporters, and neither imports a sibling.

```python
class Connector(Protocol):
    name: str
    def parse(self, raw: bytes, source: Source) -> Iterator[RawObservation]: ...

class Exporter(Protocol):
    name: str
    def export(self, dataset: PublishableDataset) -> dict[str, bytes]: ...  # relative path -> content
```

Both are pure functions over bytes and models. Connectors do no I/O, which keeps them testable without a network.

**If it had to live in the site repository.** There, `src/` is the Eleventy website and every push to main deploys it. The whole tree above would move under `pipeline/`, with its own `pyproject.toml`. The site's deploy workflow would need a path filter that ignores `pipeline/`, the pipeline's workflows would need the opposite filter, and Eleventy would have to be confirmed not to read `pipeline/`. The path rules in `CLAUDE.md` and `.claude/hooks/guard.py` would change too. A pipeline merge would share branch permissions with the live site, which is the main reason to prefer a separate repository.

## 2. Stack

Python 3.12 or later. It includes `tomllib`, `ipaddress`, `uuid`, `csv` and `hashlib`, which cover much of the work.

| Runtime dependency | Reason |
| --- | --- |
| `pydantic` 2.x | Strict validation and JSON Schema generation |
| `httpx` | Explicit timeouts, streaming size limits and control over redirects |
| `idna` | Current internationalized domain rules; the standard library codec implements the 2003 version |
| `PyYAML` | Safe writing of Sigma files (`safe_dump` only) |
| `defusedxml` | Safe OpenIOC parsing. Drop it if no approved source uses OpenIOC **[confirm]** |

| Development and CI dependency | Reason |
| --- | --- |
| `pytest`, `hypothesis` | Tests, and property tests for canonicalization and merging |
| `ruff`, `mypy` | Lint, format and types |
| `stix2-validator` | Checks STIX objects and pattern syntax. Confirm it can run fully offline **[confirm]** |
| `pySigma` | Parses and validates generated rules |
| `yara-python` | Compiles rules. Chosen because many tools still embed classic YARA; YARA-X can be added as a second check |

STIX objects are built as plain dictionaries. We use about six object types, so a runtime STIX library isn't worth its weight. Configuration is TOML because Python reads it natively. There's no database: the dataset should fit in one sorted JSON file, and the limit to revisit that is about 50 MB.

## 3. Normalized schema

### Models

Illustrative, and trimmed to the fields that matter. All models use `frozen=True`, `extra="forbid"` and `hide_input_in_errors=True`. The last one stops Pydantic from printing a rejected value, which could be a victim's address, into a public CI log.

```python
IndicatorType = Literal[
    "domain", "ipv4", "ipv6", "url", "md5", "sha1", "sha256",
    "email", "file_name", "file_path", "process_name", "app_id"]
Role = Literal["attacker_controlled", "compromised_legitimate", "shared_service", "unknown"]

class Source(Model):                    # from config/sources.toml, written by a person
    id: str                             # "example-lab"
    publisher: str
    location: HttpUrl
    parser: str
    originality: Literal["primary", "republisher"]
    license: License

class License(Model):
    spdx: str | None                    # None means no license was found
    evidence_url: HttpUrl | None        # where the license was read
    policy: Literal["redistribute", "link_only"]
    attribution: str | None             # wording the publisher requires

class Report(Model):
    id: str
    source_id: str
    url: HttpUrl                        # see section 7 on names inside URLs
    title: ReviewedText | None          # free text, so it needs a person
    published: date | None
    cites: tuple[str, ...]              # report IDs this one draws from

class Claim(Model):                     # one report's statement about one indicator
    report_id: str
    revision: str                       # commit SHA, or SHA-256 of the fetched file
    retrieved: date
    locator: str                        # generated, "row 14", never copied text
    role: Role
    hedged: bool                        # publisher said "possible" or "suspected"
    first_seen: date | None
    last_seen: date | None
    same_file_as: tuple[str, ...]       # other hashes given for the same file
    withdrawn: bool

class Indicator(Model):
    id: str
    type: IndicatorType
    value: str                          # canonical and live in memory, defanged in the store
    claims: tuple[Claim, ...]           # at least one

class TechniqueMapping(Model):
    id: str
    report_id: str
    technique_id: str                   # "T1566.002"
    domain: Literal["enterprise", "mobile"]
    attack_version: str
    mapped_by: Literal["publisher", "project"]
    evidence_locator: str               # section or page, not a quotation
    indicator_ids: tuple[str, ...]      # only where the report ties them together

class ReviewedText(Model):
    text: str
    reviewed_on: date                   # no reviewer name is stored
```

There is deliberately no field for victims, targets, sector, country, description, comments or attribution. Source comments are where identifying detail tends to sit. Actor and malware names are useful, but they need alias handling and review, so they're an open decision rather than a quiet addition.

### How unsafe states are kept out

`RawObservation` is what a connector emits. It may hold anything and can't be serialized. The gate in `safety.py` turns each one into either an `Indicator` or a `Held` result. `PublishableDataset` can only be built through the gate, revalidates everything it receives, and is the only type an exporter accepts. Python can't make this unbreakable, so a security test also checks every exporter's input type.

### Canonical form

| Type | Rule |
| --- | --- |
| Domain | Refang, lowercase, drop the trailing dot, convert to IDNA A-labels. Keep `www` and never collapse to the parent domain |
| IP | Parse with `ipaddress`. Reject private, loopback, reserved and documentation ranges |
| URL | Lowercase scheme and host, drop default ports, keep path case. Reject embedded credentials. Hold query strings and fragments |
| Hash | Lowercase hex of the right length. Reject the hash of an empty file |
| Email | Lowercase the domain only |
| Names, paths, app IDs | Unicode NFC, no control characters, case kept |

Refanging uses a fixed list of known substitutions. Anything still ambiguous is held. A host is never derived from a URL and published as its own indicator, because the site may be a compromised legitimate one.

### Deterministic IDs

`NS = uuid5(NAMESPACE_DNS, "indefenseofdefenders.org")`, fixed forever and written as a constant.

- Indicator: `uuid5(NS, "indicator|" + type + "|" + canonical_value)`
- Report: `uuid5(NS, "report|" + canonical_url)`
- Technique mapping: `uuid5(NS, "ttp|" + report_id + "|" + domain + "|" + technique_id)`

The source isn't part of an indicator's ID, so two publishers listing the same domain meet at the same record. Changing a canonical rule changes IDs, so it counts as a breaking schema version. STIX 2.1 reserves its own UUIDv5 namespace for cyber-observable objects and forbids it for domain objects, so ours is separate. STIX prefers random UUIDs for domain objects but permits this approach.

### Deduplication, merging and several publishers

1. Same type and canonical value means the same indicator.
2. Claims are combined as a set keyed by report ID, one claim per report. Re-ingesting a newer revision replaces that report's claim. Nothing is averaged or overwritten between publishers.
3. If roles disagree, the most cautious wins for scoring and exports: shared, then compromised, then unknown, then attacker-controlled.
4. Each hash is its own indicator. `same_file_as` records hashes that a source listed together, and STIX uses it to link them. We never join hashes ourselves.
5. If a publisher removes an indicator, the claim is marked withdrawn in the review PR. When no active claim is left, the STIX object is revoked and other feeds drop it.
6. Merging gives the same result in any order and when repeated.

Two publishers listing an indicator is **corroboration**, not a STIX Sighting. A Sighting says something was observed, while a second list may only be copying the first. Claims count as independent only when they come from different primary publishers and neither report cites the other. Citation is set by a person, and when it's unknown the claim doesn't raise the score. The number and names of publishers are kept in every feed that can carry them.

### Source formats

| Format | Approach | Assumption to confirm |
| --- | --- | --- |
| STIX bundle | Accept simple equality patterns joined by OR. Hold anything else | **[confirm]** version, custom object types and mobile-specific pattern paths |
| CSV | Column mapping declared per source in `sources.toml`, never guessed from headers | **[confirm]** headers, encoding, delimiter |
| Plain text | One value per line, with the type declared or matched strictly | **[confirm]** comments and mixed types |
| OpenIOC | Read simple `Indicator` items. Hold nested AND logic, since splitting it changes the meaning | **[confirm]** versions in use |
| MISP | Read attributes by an allowlist of types. Skip those with `to_ids` false, ignore comments | **[confirm]** export shape and distribution tags |
| Prose only | Link to the report. A person may transcribe indicators into `config/curated/` | **[confirm]** that some publishers offer no structured file |

An unknown column, type or object is counted and reported by name. It never fails silently.

## 4. ATT&CK mapping

- A mapping is recorded only when a person made it. `publisher` means the report states the technique ID. `project` means one of our maintainers read the described behavior and chose it, with a locator so others can check.
- Software never infers a mapping. An indicator type isn't evidence of a technique: a domain alone could be phishing, command and control or neither. No mapping is a normal result.
- Enterprise and Mobile are separate, and the domain is always stored. Spyware on a phone uses Mobile techniques even when the delivery message looks like Enterprise phishing.
- IDs are checked against a pinned ATT&CK release. If MITRE has since revoked or deprecated one, we keep the publisher's original ID, leave it out of exports, and raise it for review. We don't swap in a replacement automatically.
- Mappings normally attach to a report. They attach to an indicator only where the report makes that link.
- Tactics aren't stored, since they can be read from ATT&CK. MITRE's terms require its copyright notice to be included **[confirm wording]**.

## 5. Confidence, age and shared infrastructure

One number can't answer both "was this really malicious?" and "should it page someone today?" We publish two.

```
evidence         = base + 10 per extra independent publisher, at most +20, capped at 95
confidence       = evidence x context
detection_score  = confidence x 0.5 ^ (age_days / half_life_days)
```

| Input | Value |
| --- | --- |
| Base | 80 primary publisher, 50 republisher, 40 if the publisher hedged. The best claim sets it |
| Context | 1.0 attacker-controlled, 0.8 unknown, 0.4 compromised legitimate, 0.3 shared service |
| Half-life | IP 90 days, URL 180, domain 365, email 365. Hashes, file, process and app names don't decay |
| Age | From the latest `last_seen`, otherwise the report date. If neither exists, use a fixed factor of 0.25 for types that decay |

Retrieval and commit dates never count as freshness, because re-uploading an old list doesn't make it new. The weights are starting judgments, not measured values, and live in one file so they can be argued with.

| Tier | Detection score | Use |
| --- | --- | --- |
| `alert` | 50 or more | Suitable for alerting, or blocking after local testing |
| `hunt` | 20 to 49 | Search past logs, don't page anyone |
| `history` | below 20 | Retrospective and forensic use only |

| Example | Confidence | Detection score | Tier |
| --- | --- | --- | --- |
| Attacker domain, one primary publisher, 1 year old | 80 | 40 | hunt |
| Same domain, two independent publishers, 30 days old | 90 | 85 | alert |
| IP with unknown role, 3 years old | 64 | 0 | history |
| SHA-256, attacker-controlled, 5 years old | 80 | 80 | alert |
| Shared-service subdomain, 10 days old | 24 | 24 | hunt |

An attacker domain from one primary publisher leaves `alert` after about 8 months and `hunt` after 2 years. **Much of the likely source data is older than that, so expect the alerting feeds to be small and the history to be large.** Old data still matters: checking an old phone backup against old spyware domains is a core forensic use, so nothing is deleted for age.

Scores are rounded and use the first day of the build month as "today". That keeps builds reproducible and stops daily changes from filling review PRs. Every score is published with its inputs, for example `80 base, attacker-controlled, 365 days, domain`.

**False positives.** Vendored lists identify benign services, shared hosts, link shorteners, dynamic DNS parents and well-known domains. A bare match on a benign or very popular domain is held, whoever published it. This also limits damage if an upstream source is poisoned. Subdomains of shared services are matched exactly and never widened to the parent. Because we never resolve indicators, we can't tell who holds an IP or domain today, and the feed documentation must say so.

## 6. Exports

| | STIX 2.1 | JSON | CSV | Sigma | YARA |
| --- | --- | --- | --- | --- | --- |
| Values | live | defanged | defanged | live | live |
| Tiers | all | all | all | alert, hunt | not applicable |
| Main reader | TIP, forensic tools | scripts, website | people, spreadsheets | SIEM | file scanning |

Every export includes the build date, schema version, attribution and a statement that no match doesn't prove a device is clean. Output is sorted and byte-for-byte reproducible.

### STIX 2.1

| Internal | STIX |
| --- | --- |
| Indicator | `indicator` with `pattern_type: stix`, `confidence`, `valid_from`, `indicator_types` only where the role supports it |
| Publisher, project | `identity`, class `organization`. The project is `created_by_ref` |
| Report | `report` with `object_refs`, and the source URL in `external_references` |
| Technique | `attack-pattern` using MITRE's own object ID, with `indicates` relationships only where recorded |
| License | Statement `marking-definition` referenced from each object |
| Withdrawn | `revoked: true` |

`valid_from` is the earliest activity or report date. If a source gives no date at all, it falls back to the retrieval date, which STIX requires us to fill, and the object is labelled `date-unknown`. `valid_until` is the day the score falls below 20, and is omitted when there's no decay or no date. `created` and `modified` come from the store and change only when content changes, not on each build. Quotes and backslashes in patterns are escaped. `name` and `description` are generated from fixed templates, never from source text.

*Can't express:* our tier, role or score inputs without extensions, so the tier and role are labels and the inputs stay in JSON. A `report` can't have empty `object_refs`, so link-only reports point to the publisher identity.

*Don't generate:* a pattern that joins or splits a publisher's logic.

Mobile Verification Toolkit reads STIX indicator files and is widely used for this kind of forensics, so it's the most valuable compatibility target. Its supported pattern paths, including any that aren't standard STIX, must be checked before `process_name` and `app_id` are mapped **[confirm]**. If they differ, publish a separate MVT profile rather than bend the main feed.

### JSON

This is the fullest format: every model field, both scores, score inputs, provenance and licenses, validated by a schema in `schemas/`. Values are in a field called `value_defanged` so nobody mistakes them for live ones. The limit is that it's our own format, so consumers must write a small adapter and refang.

### CSV

One row per indicator: ID, type, `value_defanged`, tier, confidence, detection score, role, first seen, last seen, publishers, report URLs, licenses. Cells that start with `=`, `+`, `-`, `@`, a tab or a carriage return are prefixed with an apostrophe so spreadsheets don't run them. CSV can't carry per-claim detail, technique links or related hashes. Because it's defanged, it can't be loaded directly into a blocklist (see decision 3).

### Sigma

Sigma rules are batched by indicator type and tier, with deterministic rule IDs and `status: experimental`. `level` is at most `high` for alert and `low` for hunt. Publisher and report links go in `references`. Lists are split into chunks because some backends limit query length.

| Type | Log source assumed | Fields | What the organization needs |
| --- | --- | --- | --- |
| Domain | `category: dns` | `query` | DNS resolver or filtering logs |
| Domain | `product: windows`, `category: dns_query` | `QueryName` | Sysmon event 22 or equivalent |
| Domain, URL | `category: proxy` | `cs-host`, `c-uri` | A proxy or secure web gateway |
| IP | `category: firewall` | `dst_ip` | Firewall logs with destinations |
| Hash | `product: windows`, `category: process_creation` | `Hashes` | Sysmon or EDR that records that hash type |

A small organization may have none of these. The feed's README should say which rule files need which logs and suggest DNS filtering as the cheapest useful place to start. Field names will be checked against the current Sigma taxonomy **[confirm]**.

Attacker-owned domains match the exact name and its subdomains, using `query: evil.example` and `query|endswith: .evil.example`. Unknown, compromised and shared domains match exactly. Wildcards and backslashes in values are escaped. HTTPS usually hides URL paths from a proxy, so URL rules depend on TLS inspection.

*Can't express:* decay or expiry, so each rule states its build date and old rule files must be replaced, not added to.

*Don't generate a rule when:* the tier is `history`; the role is shared (hunt with STIX instead); the type is email, file name, file path, process name or app ID, because no common log source is reliable or names collide; or the behavior exists only as an ATT&CK technique. ATT&CK tags are added only when every indicator in the rule has that recorded mapping.

### YARA

Passing through a rule and generating one are different claims.

**Publisher rules** describe code or strings, can catch new variants and carry the author's judgment. We republish them unchanged when the license allows, one source file per output file, with a sidecar holding the URL, revision, license and checksum. Each file must compile alone with includes disabled. Rules with `include`, unapproved modules or external variables are held. Files with `global` rules are held too, since they alter every other rule loaded with them. We don't merge files, because rule names collide. All strings, metadata and comments are reviewed by a person, since a path or lure text can contain a name. If one has to be removed, we link to the file and don't edit the author's rule.

**Rules generated from hashes** find only that exact file. They need YARA's `hash` module, read whole files, and are slower than the hash lists that EDR and antivirus tools already accept. They look like detection engineering but add no detection. The recommendation is not to generate them in v1. If they're wanted, they go in `generated_hashes.yar`, SHA-256 only, with metadata that says "exact file match". Domains, IPs and file names never become YARA rules. If no publisher rules are licensed for reuse, the YARA feed is empty and says why.

## 7. Safety

### Personal data and victims

The gate allows known-safe fields and drops the rest. It isn't a filter that hunts for bad text.

| Input | Action |
| --- | --- |
| Domain, IP or hash with valid form, no context-list hit, from an approved source | Eligible for the PR |
| Email, URL, file name, file path, process name, app ID, any YARA text | Held until a person approves that ID |
| Report title | Not carried unless reviewed |
| Subdomain that appears to contain a person's or organization's name | Can't be detected reliably, so reviewers are told to look for it |
| Phone number, device identifier, account handle, victim IP, target list, comments, free text | Dropped and never offered for review |

**Held values must not leak through the review process.** In a public repository, PRs, logs, artifacts and caches can be read by others. CI therefore reports only a count, type and reason code. A maintainer runs `cstia review` locally to see values. Approved IDs go into `approvals.toml`. Rejections go only to an ignored local file, because even a hash of an email address can be reversed by guessing.

**URLs.** Links sent to targets may carry a unique token that identifies one person. All URL indicators are held in v1, and any with a query string, fragment or token-like path should normally be rejected.

**Email addresses.** An address in a report may be the attacker's own, a victim's hijacked account, or a real person being impersonated. Approval requires the publisher to state plainly that the attacker created or controlled it. A compromised account belongs to a victim and is never published, even though it did send malicious mail. An unclear role means no.

**Names in source URLs.** Some report addresses include a person's name. Rule 4 requires a source URL and rule 1 forbids names. Use a commit-pinned repository link where one exists, and hold the report otherwise (decision 6).

**If something slips through.** Remove the approval, or add a suppression for types that don't need approval, then rebuild, withdraw affected releases, and purge the value from Git history. Copies already downloaded can't be recalled, which is why the gate comes first. The repository needs a private contact route for these reports, and an issue template that tells people not to post the value publicly.

### Defanging

Live values exist only in memory and in STIX, Sigma and YARA files. The committed store, curated files, JSON, CSV, logs, PR text and documentation are defanged. The transform is reversible and tested: `http` becomes `hxxp`, dots in hosts and IPv4 become `[.]`, `@` becomes `[@]`, and colons in IPv6 become `[:]`. Hashes, names and paths don't need it.

### Licenses

A source with no license, an unclear one or one that hasn't been read is `link_only`. That means we publish the report link and nothing from its data, and its content doesn't raise another record's score. A public GitHub repository isn't automatically licensed for reuse. Licenses are tracked per claim and carried into each feed. Noncommercial and share-alike data goes into separate feed folders so its terms don't spread to everything else. This is a cautious engineering policy, not legal advice.

### Hostile input

Treat upstream files as possibly tampered with.

- **Network:** `fetch.py` contacts only HTTPS hosts named in `sources.toml`, checks each redirect against that list, sends no credentials, and applies time and size limits. Repository files are fetched at a commit SHA that's recorded in the claim. Indicators are never fetched or resolved.
- **Parsing:** `defusedxml` for XML, no entity expansion, depth and record limits, and no archives in v1. Never `eval`, `pickle` or unsafe YAML loading.
- **Output:** escape for each format. Values in PR text go in code spans, with control and bidirectional characters rejected, so a source can't inject links, mentions or fake log lines.
- **Poisoning:** if a source adds or removes more than 20 percent of its records in one run (and at least 50), that source is held for a closer look.
- **Instructions in content:** they're data. No language model reads source content in the pipeline. Agents who help with curation can propose, but a person checks against the original.

## 8. Validation and tests

Validation runs on every build: model checks, the JSON Schemas, `stix2-validator`, Sigma parsing, YARA compilation, and a final scan that fails if a live value appears in JSON, CSV, logs or the store.

| Test group | Needed tests |
| --- | --- |
| Canonicalization | Refang then defang returns the same value; normalizing twice changes nothing; IDNA, IPv6, odd ports, bad hashes, reserved IPs |
| IDs | Fixed expected IDs for known inputs, so an accidental change fails |
| Merge | Any order and any repetition give the same result; role conflicts; withdrawal; citation blocks corroboration |
| Score | Every example in section 5, both sides of each tier boundary, missing dates, future dates rejected |
| Connectors | One contract suite for all: normal, empty, truncated, wrong encoding, unknown columns, oversized |
| Exporters | Golden files, reproducible bytes, round trip through each validator, escaping of quotes, wildcards and backslashes |
| No-rule cases | Each "don't generate" condition in section 6 produces no rule |
| Safety | Held types can't reach any exporter; no rejected value appears in exceptions, logs or PR text; an email with an unclear role is refused |
| License | `link_only` data never appears in any output, including scores |
| Hostile input | XML entity attacks, CSV formulas, YAML tags, Markdown and log injection, redirect to an unlisted host |
| Isolation | Only `fetch.py` imports a network library; tests run with sockets blocked |

Fixtures are synthetic. They use `.example` domains, documentation IP ranges and invented hashes, and never copied source rows. Since canonicalization rejects documentation IPs, tests pass in a policy that allows them; the production default can't be changed by configuration.

**Who writes tests.** `pipeline-engineer` can't, and `opsec-qa-reviewer` is read-only, so nobody can today. The recommendation is a fifth agent, `test-engineer`, that writes only `tests/`, works from this document rather than from the implementation, and is added to `guard.py`. This keeps the builder from grading its own work and keeps the reviewer independent. The lead should also own `config/` and the ingest workflow should own `data/`, as neither has an owner in `CLAUDE.md`.

## 9. GitHub Actions flow

| Workflow | Trigger | Steps | Permissions |
| --- | --- | --- | --- |
| `ingest.yml`, job 1 | Weekly, or by hand | Fetch, parse, gate, merge, score, build, validate, write a defanged summary | `contents: read` |
| `ingest.yml`, job 2 | Job 1 passes and data changed | Open or update one PR changing only `data/store.json` | `contents: write`, `pull-requests: write` |
| `validate.yml` | Pull request | Lint, types, tests, full build, all validators, leak scan | `contents: read` |
| `publish.yml` | Push to main that changes data, config or code; monthly for score decay | Rebuild from the store, validate again, publish with checksums | `contents: write`, for releases only |

1. The PR summary shows counts per source, new and withdrawn records in defanged form, role conflicts, tier changes, held counts with no values, and license changes.
2. A person reviews and merges. There's no auto-merge, and main requires a review and passing checks. Nothing reaches the feeds before then. The PR itself is public in a public repository, so only gated records may appear in it.
3. The monthly publish recalculates age only. It adds no new records, so it needs no new PR.
4. If one source fails, its last good data stays and the PR says so. A failure is never read as "everything was removed".

Details that are easy to miss: PRs opened with the default `GITHUB_TOKEN` don't start other workflows normally, so the checks would never run; use a narrowly scoped GitHub App, or have the reviewer close and reopen the PR **[confirm current behavior]**. GitHub disables schedules in public repositories after 60 days without activity. Actions are pinned to commit SHAs, `pull_request_target` isn't used, and raw source files are never uploaded as artifacts or cached.

## 10. Open decisions

| # | Decision | Recommendation |
| --- | --- | --- |
| 1 | Separate repository or the site repository? | Separate. It keeps website deploys and pipeline permissions apart |
| 2 | Where are feeds hosted? | GitHub Releases, linked from the site. Files full of live malicious domains could get the main domain flagged by security products |
| 3 | JSON and CSV are defanged under rule 3, so small organizations can't load them into a DNS filter. Add a live, plain domain list? | Yes, after v1 proves stable: `alert` tier and attacker-controlled only, in a clearly named file. It's likely the most useful feed for a small organization, but it needs Dylan to amend rule 3 |
| 4 | Generate YARA from hashes? | No in v1. Pass through licensed publisher rules only |
| 5 | Emit STIX Sightings? | No in v1. Publisher overlap isn't an observation |
| 6 | What if a report's URL contains a person's name? | Use a neutral permalink, or leave the report out. The alternative is a written exception to rule 1 for the publisher's own URL |
| 7 | Include actor and malware names? | Not in v1. Later, as publisher-attributed labels with review, never merged across vendors' naming |
| 8 | Publish email indicators? | Only when attacker control is stated and a person approves. Shipping none in v1 is also reasonable |
| 9 | Include URLs in v1? | Hold all of them, and approve the rare ones with no per-target token |
| 10 | What license covers our output? | Apache-2.0 for code. For data, keep each publisher's terms and choose a license for our own additions after the license survey |
| 11 | Who writes tests? | A new `test-engineer` agent limited to `tests/` |
| 12 | Are the scoring weights right? | Accept them as defaults, then review after the first real ingest using the share of records in each tier |
| 13 | Which sources come first? | Two or three with a clear license and structured files. Treat prose-only publishers as link-only until someone volunteers to curate |

**To confirm before building:** everything marked **[confirm]**, the licenses of any vendored lists, and whether publishers state roles and dates often enough for the scoring to be useful. If most roles are unknown, one-publisher domains start at 64 rather than 80.
