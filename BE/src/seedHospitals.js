import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import dotenv from "dotenv";
import { User } from "./models/user.model.js";
import { Hospital } from "./models/hospital.model.js";
import { assertDemoSeedEnabled, connectLocalTestMongo } from "./utils/seedGuard.util.js";

dotenv.config();

const MONGO_URI = process.env.MONGO_URI;
assertDemoSeedEnabled({ scriptName: "seedHospitals.js" });

async function run() {
  try {
    console.log("Connecting to MongoDB for hospital seeding...");
    await connectLocalTestMongo(mongoose, MONGO_URI);
    console.log("Connected successfully.");

    // 1. Clear existing hospitals
    await Hospital.deleteMany({});
    console.log("Cleared old hospitals.");

    // 2. Create single primary hospital profile (Single-Hospital Architecture)
    const primaryHospital = await Hospital.create({
      name: "Bệnh viện Chuyên khoa Thần kinh NeuroScan",
      code: "BVTK-NS",
      address: {
        street: "78 Giải Phóng",
        ward: "Phương Mai",
        district: "Đống Đa",
        province: "Hà Nội",
      },
      status: "active",
      isActive: true,
      pricing: {
        examFee: 150000,
        mriFee: 1500000,
        aiFee: 200000,
      },
    });

    console.log("Seeded Primary Hospital:");
    console.log(`- ${primaryHospital.name} (ID: ${primaryHospital._id}, Code: ${primaryHospital.code})`);

    // 3. Clear existing demo hospital admin to avoid duplicates
    await User.deleteMany({ email: { $in: ["admin.bvbm@neuroscan.com", "admin.bvcr@neuroscan.com", "hospital.admin@neuroscan.com"] } });

    // Hash password
    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash("123456", salt);

    // Create single hospital admin (separated from system_admin)
    await User.create({
      email: "admin.bvbm@neuroscan.com",
      phone: "+84999999111",
      passwordHash,
      role: "hospital_admin",
      hospitalId: primaryHospital._id,
      isVerified: true,
      isTestAccount: true,
      profile: { name: "Quản trị Bệnh viện NeuroScan", photoUrl: "" },
    });
    console.log("Seeded Hospital Admin (hospital_admin role).");

    // 4. Attach existing staff accounts to the primary hospital
    const updateResult = await User.updateMany(
      { email: { $in: ["doctor@neuroscan.com", "nurse@neuroscan.com", "technician@neuroscan.com", "receptionist@neuroscan.com"] } },
      { $set: { hospitalId: primaryHospital._id } }
    );
    console.log(`Updated ${updateResult.modifiedCount} existing staff to belong to ${primaryHospital.name}.`);

    console.log("✅ Hospital Seeding Complete!");
  } catch (error) {
    console.error("Seeding failed:", error);
    process.exitCode = 1;
  } finally {
    if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
  }
}

run();
