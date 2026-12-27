# NeuroScan AI

A single-hospital clinical information, radiology imaging, and AI-assisted neuro-oncology diagnostic system operated by one specialized neurology hospital.

## Governance & Roles

**Hospital Profile**:
The single authoritative record of the operating hospital, capturing its legal identity, practice license, service fee schedule, clinical policies, SLA targets, and AI operating thresholds.
_Avoid_: Tenant, Organization, Client Hospital, Subscriber

**System Administrator**:
An IT operations officer responsible for infrastructure health, encrypted backups, audit trail integrity, AI model versioning, anonymized research datasets, user account lifecycle, and technical support. A **System Administrator** has zero access to patient clinical records or hospital financial approvals.
_Avoid_: SaaS Admin, Platform Super-Admin, Tenant Owner

**Hospital Administrator**:
A hospital executive responsible for maintaining the **Hospital Profile**, managing clinical and support staff, configuring MRI rooms and schedules, setting service pricing, reviewing revenue and SLA performance, granting imaging sign-off authority, and performing dual-level refund or debt approvals.
_Avoid_: Clinic Manager, Super Admin, Account Owner

**Department Head**:
A senior clinical lead responsible for medical quality oversight, **Peer Review**, multidisciplinary **Tumor Board** consultations, and clinical workload coordination within a hospital department.
_Avoid_: Team Lead, Admin Doctor

**Clinical Staff**:
Licensed medical personnel—including examining physicians, radiologists, nurses, imaging technicians, lab technicians, pharmacists, and receptionists—who deliver direct care within the hospital.
_Avoid_: Tenant Staff, Operator

**Patient**:
An individual receiving examination, diagnostic imaging, laboratory testing, or treatment at the hospital, or accessing their own medical history through the patient portal.
_Avoid_: End User, B2C User, Consumer

## Clinical & Diagnostic Workflow

**Visit**:
A single outpatient or emergency clinical encounter for a **Patient** at the hospital, tracking intake, vital signs, physician examination, imaging or lab orders, billing settlement, and completion.
_Avoid_: Session, Appointment Ticket, Case File

**Imaging Study**:
A medical imaging acquisition (such as a brain MRI or CT scan) performed for a **Visit**, comprising one or more series of slices stored in the hospital PACS and eligible for AI triage and radiologist interpretation.
_Avoid_: Scan Upload, Photo Set, Attachment

**Imaging Sign-Off**:
The formal clinical finalization of a diagnostic imaging report by a radiologist or an explicitly authorized physician holding imaging sign-off authority granted by the **Hospital Administrator**.
_Avoid_: Report Save, AI Approval

**Peer Review**:
A secondary diagnostic evaluation of a finalized **Imaging Study** performed by another specialist or **Department Head** to detect discrepancies and maintain clinical quality.
_Avoid_: Second Check, Audit Comment

**Tumor Board**:
A multidisciplinary clinical conference convened for complex neuro-oncology cases to reach a documented consensus diagnosis and treatment plan.
_Avoid_: Group Chat, Doctor Meeting

**External Referral**:
A Ministry of Health-compliant transfer package issued when sending a **Patient** from this hospital to an external receiving facility, including the printed referral form, clinical summary, and securely shared imaging package.
_Avoid_: Inter-Tenant Transfer, Cross-Hospital Sync

## Security & System Operations

**Separation of Duties**:
The governance rule prohibiting a **System Administrator** from accessing clinical care data or hospital financial approvals, and prohibiting a **Hospital Administrator** from altering infrastructure backups, AI model registries, or system-level security controls.
_Avoid_: Combined Admin, God Mode

**Patient Isolation**:
The access boundary guaranteeing that an authenticated **Patient** can only view or act on records belonging strictly to themselves and can never inspect another **Patient**'s clinical or billing records.
_Avoid_: Multi-Tenancy, Hospital Isolation

**System Operations**:
Internal hospital IT reliability tooling managed by the **System Administrator**, covering service SLA monitoring, encrypted database backup and restore, AI model lifecycle management, and hospital-wide operational announcements.
_Avoid_: SaaS Suite, Subscription Management

