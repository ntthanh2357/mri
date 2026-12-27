# Single-Hospital Architecture with Separated System and Hospital Administration

We pivoted NeuroScan AI from a multi-tenant SaaS platform serving multiple hospitals to a single-hospital HIS/RIS/PACS/AI/EMR deployment operated by one specialized neurology hospital, while deliberately preserving strict separation between `system_admin` (IT / System Administrator) and `hospital_admin` (Hospital Administrator). Multi-tenant subscription billing, tenant provisioning, cross-hospital tenant acceptance, and hospital-scoped query isolation added substantial complexity and failure modes without serving a single-hospital deployment, whereas collapsing IT and Hospital Executive privileges into one super-admin would violate healthcare least-privilege and Separation of Duties (HIPAA §164.312 / Vietnamese Circular 13/2025).

## Considered Options

1. **Retain Multi-Tenant SaaS Architecture** — Rejected because operating for a single hospital made hospital provisioning workflows, subscription expiration lockouts, tenant-isolation verification tools, and multi-hospital query scoping pure operational overhead that complicated indexes, tests, and UX.
2. **Single-Hospital with One Merged `admin` Role** — Rejected because combining IT infrastructure duties (database backups, AI model deployment, audit-log administration, account provisioning) with hospital operations and finance (service pricing, revenue reports, dual-approval refunds, debt approvals, clinical sign-off permissions) creates an over-privileged account and breaks clinical/IT auditability.
3. **Single-Hospital with Strict `system_admin` vs `hospital_admin` Separation (Chosen)** — Removes all SaaS multi-hospital scaffolding while enforcing clear RBAC boundaries (`requireSystemAdmin`, `requireHospitalAdmin`, `denyPlatformAdmin`) and keeping patient-to-patient anti-IDOR isolation.

## Consequences

- **Backward-Compatible Data Model:** Existing clinical collections keep `hospitalId` as an optional, non-required field rather than requiring destructive migrations on live MongoDB data. A single primary `Hospital` profile document stores hospital metadata, pricing, and policies.
- **Patient-Only Query Isolation:** Multi-hospital `tenancyPlugin` filtering and dozens of `bypassTenancy` workarounds are replaced by a lightweight `patientIsolationPlugin` that strictly confines `role === "patient"` queries to the caller's own records.
- **Legacy `admin` Role Handling:** Legacy `"admin"` accounts remain recognized solely as a backward-compatible alias to `system_admin` in authentication/IT middleware (never accepted in `requireHospitalAdmin`, blocked from clinical data by `denyPlatformAdmin`, and hidden from new-user creation UI).
- **External Referrals Preserved:** Outgoing referral packages to external hospitals (PDF generation, email delivery, imaging bundle) remain supported; only internal SaaS tenant-to-tenant acceptance and cross-tenant view tokens are removed.

