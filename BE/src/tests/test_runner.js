import "./assertLocalTestDb.js";
/**
 * NeuroScan AI - Enterprise Test Suite Runner
 * Designed for Clean ES-Module testing without external runtime conflicts
 */
import mongoose from 'mongoose';

// ANSI Color Helpers
const colors = {
  reset: "\x1b[0m",
  green: "\x1b[32m",
  red: "\x1b[31m",
  yellow: "\x1b[33m",
  cyan: "\x1b[36m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
};

let totalSuites = 0;
let passedSuites = 0;
let totalTests = 0;
let passedTests = 0;
let failedTests = 0;

// Test context globals
const suites = [];
let currentSuite = null;

global.describe = (name, fn) => {
  const suite = {
    name,
    fn,
    tests: [],
    beforeAllFns: [],
    afterAllFns: []
  };
  suites.push(suite);
};

global.beforeAll = (fn) => {
  if (currentSuite) {
    currentSuite.beforeAllFns.push(fn);
  }
};

global.afterAll = (fn) => {
  if (currentSuite) {
    currentSuite.afterAllFns.push(fn);
  }
};

global.test = global.it = (name, fn) => {
  if (currentSuite) {
    currentSuite.tests.push({ name, fn });
  }
};

global.expect = (actual) => {
  return {
    toBe: (expected) => {
      if (actual !== expected) {
        throw new Error(`Expected ${JSON.stringify(expected)}, but got ${JSON.stringify(actual)}`);
      }
    },
    toEqual: (expected) => {
      const a = JSON.stringify(actual);
      const b = JSON.stringify(expected);
      if (a !== b) {
        throw new Error(`Expected deep equality: ${b} !== ${a}`);
      }
    },
    toBeDefined: () => {
      if (actual === undefined) {
        throw new Error(`Expected value to be defined, but got undefined`);
      }
    },
    toBeNull: () => {
      if (actual !== null) {
        throw new Error(`Expected null, but got ${actual}`);
      }
    },
    toBeGreaterThan: (expected) => {
      if (!(actual > expected)) {
        throw new Error(`Expected ${actual} to be greater than ${expected}`);
      }
    },
    toBeGreaterThanOrEqual: (expected) => {
      if (!(actual >= expected)) {
        throw new Error(`Expected ${actual} to be greater than or equal to ${expected}`);
      }
    },
    toBeLessThan: (expected) => {
      if (!(actual < expected)) {
        throw new Error(`Expected ${actual} to be less than ${expected}`);
      }
    },
    toBeLessThanOrEqual: (expected) => {
      if (!(actual <= expected)) {
        throw new Error(`Expected ${actual} to be less than or equal to ${expected}`);
      }
    },
    toContain: (expected) => {
      if (typeof actual === 'string' || Array.isArray(actual)) {
        if (!actual.includes(expected)) {
          throw new Error(`Expected ${JSON.stringify(actual)} to contain ${JSON.stringify(expected)}`);
        }
      } else {
        throw new Error(`Expected ${actual} to be string or array for toContain`);
      }
    },
    toBeTruthy: () => {
      if (!actual) {
        throw new Error(`Expected truthy, but got ${actual}`);
      }
    },
    toBeFalsy: () => {
      if (actual) {
        throw new Error(`Expected falsy, but got ${actual}`);
      }
    },
    toThrow: (expectedMsg) => {
      let threw = false;
      let errObj = null;
      try {
        if (typeof actual === 'function') {
          actual();
        }
      } catch (err) {
        threw = true;
        errObj = err;
      }
      if (!threw) {
        throw new Error(`Expected function to throw, but it did not`);
      }
      if (expectedMsg && !errObj.message.includes(expectedMsg)) {
        throw new Error(`Expected error message to include "${expectedMsg}", but got "${errObj.message}"`);
      }
    },
    rejects: {
      toThrow: async (expectedMsg) => {
        let threw = false;
        let errObj = null;
        try {
          await actual;
        } catch (err) {
          threw = true;
          errObj = err;
        }
        if (!threw) {
          throw new Error(`Expected async operation to reject, but it resolved`);
        }
        if (expectedMsg && !errObj.message.includes(expectedMsg)) {
          throw new Error(`Expected rejection message to include "${expectedMsg}", but got "${errObj.message}"`);
        }
      }
    }
  };
};

// Main Runner Execution
async function runAllTests() {
  console.log(`\n${colors.bold}${colors.cyan}======================================================================${colors.reset}`);
  console.log(`${colors.bold}${colors.cyan}   NEUROSCAN AI: AUTOMATED CLINICAL WORKFLOW & SERVICE TEST SUITE     ${colors.reset}`);
  console.log(`${colors.bold}${colors.cyan}======================================================================${colors.reset}\n`);

  const testFiles = [
    '../services/__tests__/visit.service.test.js',
    '../services/__tests__/hospitalBed.service.test.js',
    '../services/__tests__/imaging.service.test.js',
    '../services/__tests__/reportPdf.service.test.js',
    '../services/__tests__/fieldCrypto.service.test.js',
    '../services/__tests__/patientIdentity.service.test.js',
    '../services/__tests__/contrastConsent.service.test.js',
    '../services/__tests__/medicineReminder.service.test.js',
    '../services/__tests__/queueTicket.service.test.js',
    '../services/__tests__/vitalsSafety.service.test.js',
    '../services/__tests__/preScreening.service.test.js',
    '../services/__tests__/vitalSign.service.test.js',
    '../services/__tests__/recordShare.service.test.js',
    '../services/__tests__/sharedRecord.service.test.js',
    '../services/__tests__/scannedDocument.service.test.js',
    '../services/__tests__/shareItems.service.test.js',
    '../services/__tests__/visitProgress.service.test.js',
    '../services/__tests__/mriPrep.service.test.js',
    '../services/__tests__/patientInvoice.service.test.js',
    '../services/__tests__/pdfSignature.service.test.js',
    '../services/__tests__/recordCopy.service.test.js',
    '../services/__tests__/patientChat.service.test.js',
    './tenancy_and_transaction.test.js',
    './admin_lock_role.test.js',
    './clinical_workflow_e2e.test.js',
    './schedule_registration.test.js',
    './my_assignments.test.js',
    './auth_session_rate_limit.test.js',
    './patient_routes_authz.test.js',
    './visit_routes_authz.test.js',
    './imaging_authz.test.js',
    './image_source_ssrf.test.js',
    './prescription_scope.test.js',
    './storage_access_authz.test.js',
    './task_authz.test.js',
    './lab_critical_value.test.js',
    './sensitive_field_crypto.test.js',
    './queue_ticket_routes_authz.test.js',
    './record_share_routes_authz.test.js',
    './record_copy_routes_authz.test.js',
    './emergency_protocol.test.js',
    './referral_package_email.test.js',
    './single_device_and_geoip.test.js',
    './neuro_oncology_pacs_workflow.test.js',
    './pacs_concurrent_upload_and_drive_queue.test.js',
    './mega_audit_v3_remediation.test.js',
    './v34_business_rules.test.js',
    './v34_security_hardening.test.js',
    './mri_safety_v34.test.js',
    './remaining_bugs_v34.test.js',
    './ai_storage_remediation.test.js',
    './triage_and_multislice_ai.test.js',
    './e2e_critical_flows.test.js',
    './sprint_a_security_auth_tenancy.test.js',
    './sprint_b_clinical_mri_emr_cdss.test.js',
    './sprint_c_billing_payos_bhyt_stock.test.js',
    './sprint_d_patient_vault_pdf_storage.test.js',
    './sprint_e_pharmacy_ops_scheduling_admin.test.js',
    './sprint_f1_hotfixes.test.js',
    './sprint_f2_security_p0_p1.test.js',
    './sprint_f3_billing_pharmacy_p1.test.js',
    './sprint_f4_clinical_media_admin_p1.test.js',
    './sprint_f5_p2_polish_hardening.test.js',
    './sprint_g1_hotfixes_flows.test.js',
    './sprint_g2_rbac_clinical_billing_flows.test.js',
    './sprint_g3_orphans_admin_parity.test.js',
    './sprint_g4_p2_polish_parity.test.js',
    './sprint_h1_p0_clinical_billing_safety.test.js',
    './sprint_t1_continuity_p1.test.js',
    './sprint_t2_perf_and_sync_p1.test.js',
    './sprint_t3_polish_parity_p2.test.js',
    './sprint_t4_real_hospital_p0_p1.test.js',
    './mdt_consultation_discussion.test.js',
    './dicom_study_validation.test.js',
  ];

  // Vô hiệu hóa gửi SMTP Gmail thật khi chạy test runner (tránh chạm hạn mức Gmail và rút ngắn thời gian chạy)
  process.env.EMAIL_USER = '';
  process.env.EMAIL_PASS = '';

  const startTime = Date.now();

  const targetFiles = process.env.ONLY ? testFiles.filter((f) => f.includes(process.env.ONLY)) : testFiles;

  for (const file of targetFiles) {
    // Reset per-file suites collection
    suites.length = 0;

    // Import file to trigger describe blocks
    await import(file);

    for (const suite of suites) {
      totalSuites++;
      currentSuite = suite;
      console.log(`\n${colors.bold}RUNNING SUITE:${colors.reset} ${suite.name}`);

      // Run suite registration
      await suite.fn();

      // Execute beforeAll
      for (const beforeFn of suite.beforeAllFns) {
        await beforeFn();
      }

      let suitePassed = true;

      for (const t of suite.tests) {
        totalTests++;
        const testStart = Date.now();
        try {
          await t.fn();
          const duration = Date.now() - testStart;
          console.log(`  ${colors.green}✔ PASS${colors.reset} ${t.name} ${colors.dim}(${duration}ms)${colors.reset}`);
          passedTests++;
        } catch (err) {
          suitePassed = false;
          failedTests++;
          console.log(`  ${colors.red}✖ FAIL${colors.reset} ${t.name}`);
          console.log(`    ${colors.red}Error:${colors.reset} ${err.message}`);
          if (err.stack) {
            console.log(`    ${colors.dim}${err.stack.split('\n').slice(1, 4).join('\n    ')}${colors.reset}`);
          }
        }
      }

      // Execute afterAll
      for (const afterFn of suite.afterAllFns) {
        try {
          await afterFn();
        } catch (err) {
          console.error("Error in afterAll:", err.message);
        }
      }

      if (suitePassed) {
        passedSuites++;
      }
    }
  }

  const totalDuration = ((Date.now() - startTime) / 1000).toFixed(2);

  console.log(`\n${colors.bold}${colors.cyan}======================================================================${colors.reset}`);
  console.log(`${colors.bold}SUMMARY REPORT${colors.reset}`);
  console.log(`${colors.bold}${colors.cyan}======================================================================${colors.reset}`);
  console.log(`Suites: ${passedSuites === totalSuites ? colors.green : colors.yellow}${passedSuites}/${totalSuites} passed${colors.reset}`);
  console.log(`Tests:  ${failedTests === 0 ? colors.green : colors.red}${passedTests}/${totalTests} passed${colors.reset} ${failedTests > 0 ? `(${failedTests} failed)` : ''}`);
  console.log(`Duration: ${totalDuration}s`);
  console.log(`${colors.bold}${colors.cyan}======================================================================${colors.reset}\n`);

  if (failedTests > 0) {
    process.exit(1);
  }

  const isMain = process.argv[1] && (process.argv[1].endsWith("test_runner.js") || process.argv[1].endsWith("test_runner"));
  if (isMain) {
    process.exit(0);
  }
}

export const runClinicalTests = runAllTests;

const isMain = process.argv[1] && (process.argv[1].endsWith("test_runner.js") || process.argv[1].endsWith("test_runner"));
if (isMain) {
  runAllTests().catch((err) => {
    console.error("FATAL RUNNER ERROR:", err);
    process.exit(1);
  });
}
