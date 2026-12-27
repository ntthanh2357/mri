import mongoose from "mongoose";
import "./test_runner.js";
import { tenantStorage } from "../middlewares/tenant.middleware.js";
import { Hospital } from "../modules/hospital/models/hospital.model.js";
import { User } from "../modules/auth/models/user.model.js";
import { Visit } from "../models/visit.model.js";
import { DicomStudy } from "../modules/imaging/models/dicomStudy.model.js";
import { DicomSeries } from "../modules/imaging/models/dicomSeries.model.js";
import { createDicomStudy, isValidDicomUid } from "../modules/imaging/dicom.controller.js";

const makeRes = () => ({
  statusCode: 200,
  body: null,
  status(code) {
    this.statusCode = code;
    return this;
  },
  json(payload) {
    this.body = payload;
    return this;
  },
});

describe("DICOM Study PACS Validation (PS3.5 UID, sliceCount, Duplicate 409)", () => {
  let hospitalA;
  let hospitalB;
  let techA;
  let techB;
  let visitA;
  let visitB;
  const createdStudyIds = [];
  const tag = Date.now();

  beforeAll(async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(process.env.TEST_MONGO_URI || "mongodb://127.0.0.1:27017/neuroscan_qa_test");
    }

    await tenantStorage.run({ bypassTenancy: true, isSuperAdmin: true }, async () => {
      hospitalA = await Hospital.create({ name: `BV PACS A ${tag}`, code: `PACSA${tag}`, status: "active" });
      hospitalB = await Hospital.create({ name: `BV PACS B ${tag}`, code: `PACSB${tag}`, status: "active" });

      techA = await User.create({
        email: `tech.pacs.a.${tag}@test.local`,
        passwordHash: "hash",
        role: "technician",
        hospitalId: hospitalA._id,
        isVerified: true,
        profile: { name: "KTV PACS A" },
      });
      techB = await User.create({
        email: `tech.pacs.b.${tag}@test.local`,
        passwordHash: "hash",
        role: "technician",
        hospitalId: hospitalB._id,
        isVerified: true,
        profile: { name: "KTV PACS B" },
      });

      const patientA = await User.create({
        email: `pat.pacs.a.${tag}@test.local`,
        passwordHash: "hash",
        role: "patient",
        hospitalId: hospitalA._id,
        isVerified: true,
        profile: { name: "BN PACS A", medicalId: `BNP${tag}A` },
      });
      const patientB = await User.create({
        email: `pat.pacs.b.${tag}@test.local`,
        passwordHash: "hash",
        role: "patient",
        hospitalId: hospitalB._id,
        isVerified: true,
        profile: { name: "BN PACS B", medicalId: `BNP${tag}B` },
      });

      visitA = await Visit.create({
        hospitalId: hospitalA._id,
        patientId: patientA._id,
        status: "đang chụp",
      });
      visitB = await Visit.create({
        hospitalId: hospitalA._id,
        patientId: patientB._id,
        status: "đang chụp",
      });
    });
  });

  afterAll(async () => {
    await tenantStorage.run({ bypassTenancy: true, isSuperAdmin: true }, async () => {
      if (createdStudyIds.length) {
        await DicomSeries.deleteMany({ studyId: { $in: createdStudyIds } });
        await DicomStudy.deleteMany({ _id: { $in: createdStudyIds } });
      }
      if (visitA || visitB) {
        await Visit.deleteMany({ _id: { $in: [visitA?._id, visitB?._id].filter(Boolean) } });
      }
      await User.deleteMany({ email: { $regex: `pacs\\.[ab]\\.${tag}@test\\.local$` } });
      await Hospital.deleteMany({ code: { $in: [`PACSA${tag}`, `PACSB${tag}`] } });
    });
  });

  test("1. isValidDicomUid kiểm tra đúng chuẩn DICOM PS3.5 §9", () => {
    expect(isValidDicomUid("1.2.826.0.1.3680043.8.498.2001")).toBe(true);
    expect(isValidDicomUid("1.2.840.113619.2.55.3.604688119.868")).toBe(true);
    expect(isValidDicomUid("abc<script>!!")).toBe(false);
    expect(isValidDicomUid("1.02.3")).toBe(false); // leading zero
    expect(isValidDicomUid("1.2.")).toBe(false);
    expect(isValidDicomUid("1." + "2".repeat(64))).toBe(false); // > 64 ký tự
    expect(isValidDicomUid("")).toBe(false);
    expect(isValidDicomUid(12345)).toBe(false);
  });

  test("2. Từ chối StudyInstanceUID sai định dạng với HTTP 400", async () => {
    const res = makeRes();
    await tenantStorage.run({ hospitalId: hospitalA._id }, async () => {
      await createDicomStudy(
        {
          user: { id: techA._id, role: "technician", hospitalId: hospitalA._id },
          body: {
            visitId: visitA._id,
            studyUID: "abc<script>!!",
            seriesList: [{ seriesDescription: "AX T2 FLAIR", sliceCount: 20 }],
          },
        },
        res
      );
    });
    expect(res.statusCode).toBe(400);
    expect(res.body.success).toBe(false);
  });

  test("3. Từ chối SeriesInstanceUID sai định dạng với HTTP 400", async () => {
    const res = makeRes();
    await tenantStorage.run({ hospitalId: hospitalA._id }, async () => {
      await createDicomStudy(
        {
          user: { id: techA._id, role: "technician", hospitalId: hospitalA._id },
          body: {
            visitId: visitA._id,
            studyUID: `1.2.826.0.1.3680043.8.498.${tag}.10`,
            seriesList: [{ seriesDescription: "AX T2 FLAIR", seriesUID: "bad-uid!", sliceCount: 20 }],
          },
        },
        res
      );
    });
    expect(res.statusCode).toBe(400);
    expect(res.body.success).toBe(false);
  });

  test("4. Từ chối sliceCount âm hoặc không nguyên với HTTP 400", async () => {
    for (const badSlice of [-5, 12.5, "abc"]) {
      const res = makeRes();
      await tenantStorage.run({ hospitalId: hospitalA._id }, async () => {
        await createDicomStudy(
          {
            user: { id: techA._id, role: "technician", hospitalId: hospitalA._id },
            body: {
              visitId: visitA._id,
              studyUID: `1.2.826.0.1.3680043.8.498.${tag}.11`,
              seriesList: [{ seriesDescription: "AX T2 FLAIR", sliceCount: badSlice }],
            },
          },
          res
        );
      });
      expect(res.statusCode).toBe(400);
      expect(res.body.success).toBe(false);
    }
  });

  test("5. Tạo Study hợp lệ, tính đúng totalSlices và chống trùng StudyInstanceUID (409 Conflict)", async () => {
    const dupUid = `1.2.826.0.1.3680043.8.498.${tag}.99`;
    const reqPayload = {
      user: { id: techA._id, role: "technician", hospitalId: hospitalA._id },
      body: {
        visitId: visitA._id,
        studyUID: dupUid,
        accessionNumber: `ACC-${tag}`,
        seriesList: [
          { seriesDescription: "AX T2 FLAIR", seriesUID: `${dupUid}.1`, sliceCount: 24 },
          { seriesDescription: "AX DWI b1000", seriesUID: `${dupUid}.2`, sliceCount: 20 },
        ],
      },
    };

    const res1 = makeRes();
    await tenantStorage.run({ hospitalId: hospitalA._id }, async () => {
      await createDicomStudy(reqPayload, res1);
    });
    expect(res1.statusCode).toBe(201);
    expect(res1.body.data.study.totalSlices).toBe(44);
    createdStudyIds.push(res1.body.data.study._id);

    // Gửi lại cùng studyUID trong cùng bệnh viện -> 409 Conflict
    const res2 = makeRes();
    await tenantStorage.run({ hospitalId: hospitalA._id }, async () => {
      await createDicomStudy(reqPayload, res2);
    });
    expect(res2.statusCode).toBe(409);
    expect(res2.body.success).toBe(false);

    // Mô hình Single-Hospital: StudyInstanceUID là duy nhất toàn viện -> trùng trên lượt khám khác vẫn trả 409 Conflict
    const resDupOtherVisit = makeRes();
    await tenantStorage.run({ hospitalId: hospitalA._id }, async () => {
      await createDicomStudy(
        {
          user: { id: techB._id, role: "technician", hospitalId: hospitalA._id },
          body: {
            visitId: visitB._id,
            studyUID: dupUid,
            seriesList: [{ seriesDescription: "AX T2 FLAIR", sliceCount: 16 }],
          },
        },
        resDupOtherVisit
      );
    });
    expect(resDupOtherVisit.statusCode).toBe(409);

    // StudyInstanceUID khác biệt -> tạo mới thành công 201
    const resDistinct = makeRes();
    await tenantStorage.run({ hospitalId: hospitalA._id }, async () => {
      await createDicomStudy(
        {
          user: { id: techB._id, role: "technician", hospitalId: hospitalA._id },
          body: {
            visitId: visitB._id,
            studyUID: `${dupUid}.200`,
            seriesList: [{ seriesDescription: "AX T2 FLAIR", sliceCount: 16 }],
          },
        },
        resDistinct
      );
    });
    expect(resDistinct.statusCode).toBe(201);
    createdStudyIds.push(resDistinct.body.data.study._id);
  });

  test("6. Nhiều Study cùng bệnh viện không có studyUID (chuỗi rỗng) vẫn tạo được bình thường", async () => {
    const makeReq = () => ({
      user: { id: techA._id, role: "technician", hospitalId: hospitalA._id },
      body: {
        visitId: visitA._id,
        studyUID: "",
        seriesList: [{ seriesDescription: "AX T2 FLAIR", sliceCount: 12 }],
      },
    });

    const r1 = makeRes();
    const r2 = makeRes();
    await tenantStorage.run({ hospitalId: hospitalA._id }, async () => {
      await createDicomStudy(makeReq(), r1);
      await createDicomStudy(makeReq(), r2);
    });
    expect(r1.statusCode).toBe(201);
    expect(r2.statusCode).toBe(201);
    createdStudyIds.push(r1.body.data.study._id, r2.body.data.study._id);
  });
});

