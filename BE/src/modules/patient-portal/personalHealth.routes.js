import { Router } from "express";
import { protect, checkRole, denyPlatformAdmin } from "../../middlewares/auth.middleware.js";
import {
  getVitalsTrend,
  getMedicineReminders,
  getLabResultsWithExplanation,
  getEmrSummaryForPatient
} from "./personalHealth.controller.js";

const router = Router();
router.use(protect);
router.use(denyPlatformAdmin);
router.use(checkRole(["patient", "doctor", "department_head", "nurse", "radiologist"]));

router.get("/vitals-trend", getVitalsTrend);
router.get("/medicine-reminders", getMedicineReminders);
router.get("/lab-results", getLabResultsWithExplanation);
router.get("/emr-summary", getEmrSummaryForPatient);

export default router;
