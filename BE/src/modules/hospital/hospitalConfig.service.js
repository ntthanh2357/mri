import { Hospital } from "./models/hospital.model.js";

const PRIMARY_HOSPITAL_TTL_MS = 60_000;
let cachedPrimaryHospital = null;
let cachedModelRef = null;
let cachedAt = 0;

/**
 * Resolve the single primary hospital profile for this NeuroScan AI deployment.
 * Uses a lightweight 60s in-memory cache scoped to the model reference; call
 * `invalidatePrimaryHospitalCache()` whenever hospital profile/pricing/policies change.
 */
export const getPrimaryHospital = async ({
  HospitalModel = Hospital,
  forceRefresh = false,
} = {}) => {
  const now = Date.now();
  if (
    !forceRefresh &&
    cachedPrimaryHospital &&
    cachedModelRef === HospitalModel &&
    now - cachedAt < PRIMARY_HOSPITAL_TTL_MS
  ) {
    return cachedPrimaryHospital;
  }

  let hospital = await HospitalModel.findOne({ isActive: { $ne: false } })
    .sort({ createdAt: 1 })
    .lean();

  if (!hospital) {
    hospital = await HospitalModel.findOne({}).sort({ createdAt: 1 }).lean();
  }

  if (hospital) {
    cachedPrimaryHospital = hospital;
    cachedModelRef = HospitalModel;
    cachedAt = now;
  }
  return hospital || null;
};

export const getPrimaryHospitalId = async (opts = {}) => {
  const hospital = await getPrimaryHospital(opts);
  return hospital?._id || null;
};

export const invalidatePrimaryHospitalCache = () => {
  cachedPrimaryHospital = null;
  cachedModelRef = null;
  cachedAt = 0;
};

export default {
  getPrimaryHospital,
  getPrimaryHospitalId,
  invalidatePrimaryHospitalCache,
};

