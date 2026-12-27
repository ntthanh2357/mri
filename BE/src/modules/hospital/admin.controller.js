/**
 * Admin Controller Barrel Facade (Single-Hospital v3.5).
 * Decomposed by Separation of Duties into 4 domain-focused controllers:
 *  - systemOps.controller.js       (system_admin IT Ops, Users, Datasets, Audit, Backup/Restore, SLA, Announcements)
 *  - aiMlops.controller.js         (system_admin AI Active Learning, Model Registry, Chatbot Config)
 *  - hospitalAdmin.controller.js   (hospital_admin Dashboard, Pricing, Policies, Imaging Sign-Off Grants)
 *  - hospitalReports.controller.js (hospital_admin/doctor Monthly Revenue & Drug Reports + CSV Export)
 */
export * from "./systemOps.controller.js";
export * from "./aiMlops.controller.js";
export * from "./hospitalAdmin.controller.js";
export * from "./hospitalReports.controller.js";
