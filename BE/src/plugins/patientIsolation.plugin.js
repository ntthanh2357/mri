import mongoose from "mongoose";
import { tenantStorage } from "../middlewares/tenant.middleware.js";

/**
 * Single-Hospital Patient Isolation Plugin (Anti-IDOR).
 *
 * Replaces legacy multi-hospital tenancy scoping:
 * - Hospital staff, hospital_admin, system_admin, and background workers operate on
 *   the single hospital's collections directly without multi-tenant hospitalId guards.
 * - Authenticated patients (role === "patient") are strictly confined to records owned
 *   by their own userId via `patientId`, `userId`, or `patient_id`. Schemas without any
 *   patient ownership field fail closed (`{ _id: null }`) so patients can never query
 *   internal hospital operational collections.
 */
export const patientIsolationPlugin = (schema) => {
  const resolvePatientMatch = (schemaObj, rawUserId) => {
    if (!rawUserId) return { _id: null };
    const patientFields = ["patientId", "userId", "patient_id"].filter((f) =>
      Boolean(schemaObj?.path(f))
    );
    if (patientFields.length === 0) return { _id: null };
    const idStr = String(rawUserId);
    const idObj = mongoose.Types.ObjectId.isValid(idStr) ? new mongoose.Types.ObjectId(idStr) : idStr;
    const matchForField = (field) => {
      const pathType = schemaObj?.path(field)?.instance;
      return { [field]: pathType === "ObjectId" || pathType === "ObjectID" ? idObj : idStr };
    };
    if (patientFields.length === 1) return matchForField(patientFields[0]);
    return { $or: patientFields.map(matchForField) };
  };

  const applyPatientIsolation = function (next) {
    try {
      const store = tenantStorage.getStore();
      const queryOpts = typeof this.getOptions === "function" ? this.getOptions() : {};

      // Allow explicit server-side bypass (e.g., anonymized queue wait count, internal lookups)
      if (queryOpts && (queryOpts.bypassPatientIsolation === true || queryOpts.bypassTenancy === true)) {
        return next();
      }

      if (store && (store.bypassPatientIsolation || store.bypassTenancy)) {
        return next();
      }

      // Enforce strict patient-to-patient anti-IDOR isolation (fail-closed if userId missing)
      if (store && store.role === "patient") {
        if (typeof this.where === "function") {
          if (!store.userId) {
            this.where({ _id: null });
            return next();
          }
          const schemaObj = this.model?.schema || schema;
          const patientFields = ["patientId", "userId", "patient_id"].filter((f) =>
            Boolean(schemaObj?.path(f))
          );
          if (patientFields.length === 1) {
            this.where({ [patientFields[0]]: store.userId });
          } else if (patientFields.length > 1) {
            // Use $and so caller's top-level $or conditions are preserved rather than overwritten
            if (typeof this.and === "function") {
              this.and([{ $or: patientFields.map((f) => ({ [f]: store.userId })) }]);
            } else {
              this.where({ $or: patientFields.map((f) => ({ [f]: store.userId })) });
            }
          } else {
            this.where({ _id: null });
          }
        }
        return next();
      }

      return next();
    } catch (err) {
      return next(err);
    }
  };

  const applyPatientAggregateIsolation = function (next) {
    try {
      const store = tenantStorage.getStore();
      const aggOpts = this.options || {};
      if (aggOpts.bypassPatientIsolation === true || aggOpts.bypassTenancy === true) {
        return next();
      }
      if (store && (store.bypassPatientIsolation || store.bypassTenancy)) {
        return next();
      }
      if (store && store.role === "patient") {
        const schemaObj = this._model?.schema || schema;
        const matchStage = { $match: resolvePatientMatch(schemaObj, store.userId) };
        if (typeof this.pipeline === "function") {
          this.pipeline().unshift(matchStage);
        }
      }
      return next();
    } catch (err) {
      return next(err);
    }
  };

  schema.pre("find", applyPatientIsolation);
  schema.pre("findOne", applyPatientIsolation);
  schema.pre("countDocuments", applyPatientIsolation);
  schema.pre("distinct", applyPatientIsolation);
  schema.pre("findOneAndUpdate", applyPatientIsolation);
  schema.pre("findOneAndReplace", applyPatientIsolation);
  schema.pre("updateOne", applyPatientIsolation);
  schema.pre("updateMany", applyPatientIsolation);
  schema.pre("findOneAndDelete", applyPatientIsolation);
  schema.pre("deleteOne", applyPatientIsolation);
  schema.pre("deleteMany", applyPatientIsolation);
  schema.pre("aggregate", applyPatientAggregateIsolation);

  // Preserve optional hospitalId metadata on new documents when available in session context
  schema.pre("validate", function (next) {
    const store = tenantStorage.getStore();
    if (store?.hospitalId && (this.isNew || !this.hospitalId) && schema.path("hospitalId")) {
      this.hospitalId = store.hospitalId;
    }
    next();
  });
};

export default patientIsolationPlugin;

