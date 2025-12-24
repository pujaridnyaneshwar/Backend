const express = require("express");
const cors = require("cors");
const dotenv = require("dotenv");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const db = require("./db");

dotenv.config();

const app = express();
const port = process.env.PORT || 4000;

app.use(cors());
app.use(express.json());

const uploadsDir = path.join(__dirname, "uploads");
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}

const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, uploadsDir);
  },
  filename: function (req, file, cb) {
    const uniqueSuffix = Date.now() + "-" + Math.round(Math.random() * 1e9);
    const ext = path.extname(file.originalname);
    cb(null, "proof-" + uniqueSuffix + ext);
  }
});

const upload = multer({ storage });

app.use("/uploads", express.static(uploadsDir));

app.put("/api/complaints/:id/feedback", async (req, res) => {
  const { id } = req.params;
  const { feedback, rating } = req.body;

  if (rating === undefined || rating === null) {
    return res.status(400).json({ message: "Rating is required" });
  }

  try {
    await db.query(
      "UPDATE complaints SET feedback = ?, rating = ?, updated_at = NOW() WHERE id = ?",
      [feedback || null, rating, id]
    );

    const [rows] = await db.query(
      "SELECT c.*, ct.email AS citizen_email, o.name AS assigned_officer_name FROM complaints c LEFT JOIN citizens ct ON c.citizen_id = ct.id LEFT JOIN officers o ON c.assigned_to = o.id WHERE c.id = ?",
      [id]
    );

    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ message: "Failed to submit feedback" });
  }
});

app.post("/api/citizens/register", async (req, res) => {
  const { name, phone, email, propertyTaxNumber, zone, ward, password } = req.body;

  if (!name || !phone || !email || !propertyTaxNumber || !zone || !ward || !password) {
    return res.status(400).json({ message: "Missing required fields" });
  }

  try {
    const [existing] = await db.query(
      "SELECT id FROM citizens WHERE phone = ?",
      [phone]
    );

    if (existing.length > 0) {
      return res.status(409).json({ message: "Citizen already registered" });
    }

    const hashedPassword = crypto
      .createHash("sha256")
      .update(password)
      .digest("hex");

    const [result] = await db.query(
      "INSERT INTO citizens (name, phone, email, property_tax_number, zone, ward, password) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [name, phone, email, propertyTaxNumber, zone, ward, hashedPassword]
    );

    const citizen = {
      id: result.insertId,
      name,
      phone,
      email,
      propertyTaxNumber,
      zone,
      ward
    };

    res.status(201).json(citizen);
  } catch (err) {
    if (err && err.code === "ER_DUP_ENTRY") {
      return res.status(409).json({ message: "Citizen already registered" });
    }
    const detail =
      (err && (err.sqlMessage || err.message)) || "Failed to register citizen";
    res.status(500).json({ message: detail });
  }
});

app.post("/api/citizens/login", async (req, res) => {
  const { phone, password } = req.body;

  if (!phone || !password) {
    return res
      .status(400)
      .json({ message: "Phone and password are required" });
  }

  try {
    const [rows] = await db.query(
      "SELECT id, name, phone, email, property_tax_number AS propertyTaxNumber, zone, ward, password FROM citizens WHERE phone = ?",
      [phone]
    );

    if (rows.length === 0) {
      return res
        .status(401)
        .json({ message: "Citizen not registered. Please register first." });
    }

    const citizenRow = rows[0];

    const hashedPassword = crypto
      .createHash("sha256")
      .update(password)
      .digest("hex");

    if (citizenRow.password !== hashedPassword) {
      return res
        .status(401)
        .json({ message: "Invalid phone or password" });
    }

    const citizen = {
      id: citizenRow.id,
      name: citizenRow.name,
      phone: citizenRow.phone,
      email: citizenRow.email,
      propertyTaxNumber: citizenRow.propertyTaxNumber,
      zone: citizenRow.zone,
      ward: citizenRow.ward
    };

    res.json(citizen);
  } catch (err) {
    res.status(500).json({ message: "Failed to login" });
  }
});

app.post("/api/admin/login", async (req, res) => {
  const { username, password } = req.body;

  if (!username || !password) {
    return res.status(400).json({ message: "Username and password are required" });
  }

  // Hardcoded admin credentials as requested
  if (username === "admin" && password === "admin123") {
    return res.json({
      id: 0,
      username: "admin",
      role: "admin",
      name: "System Administrator"
    });
  } else {
    return res.status(401).json({ message: "Invalid admin credentials" });
  }
});

app.post("/api/officer/login", async (req, res) => {
  const { username, password } = req.body;

  if (!username || !password) {
    return res.status(400).json({ message: "Username and password are required" });
  }

  try {
    const [rows] = await db.query(
      "SELECT id, username, password, department FROM officers WHERE username = ?",
      [username]
    );

    if (rows.length === 0) {
      return res.status(401).json({ message: "Invalid officer credentials" });
    }

    const officer = rows[0];

    if (officer.password !== password) {
      return res.status(401).json({ message: "Invalid officer credentials" });
    }

    return res.json({
      id: officer.id,
      username: officer.username,
      role: "officer",
      department: officer.department
    });
  } catch (err) {
    res.status(500).json({ message: "Failed to login officer" });
  }
});

app.post("/api/complaints", async (req, res) => {
  const {
    citizenId,
    citizenName,
    citizenPhone,
    ward,
    zone,
    department,
    issue,
    description,
    priority,
    adminCreate,
    loginPassword
  } = req.body;

  if (!issue || !department || !ward) {
    return res.status(400).json({ message: "Missing required fields" });
  }

  try {
    let finalCitizenId = citizenId || null;
    const complaintZone = zone || "Admin Zone";

    if (adminCreate && !finalCitizenId && citizenName && citizenPhone) {
      let derivedCitizenId = null;
      const [existing] = await db.query(
        "SELECT id FROM citizens WHERE phone = ?",
        [citizenPhone]
      );

      if (existing.length > 0) {
        derivedCitizenId = existing[0].id;
      } else {
        if (!loginPassword) {
          return res.status(400).json({ message: "Login password is required for new applicant" });
        }

        const hashedPassword = crypto
          .createHash("sha256")
          .update(loginPassword)
          .digest("hex");

        const autoEmail = `auto-${citizenPhone}@sangli.gov.in`;
        const autoPropertyTax = `ADMIN-${citizenPhone}`;
        const zoneValue = zone || "Admin Zone";
        const wardValue = ward;

        const [citizenResult] = await db.query(
          "INSERT INTO citizens (name, phone, email, property_tax_number, zone, ward, password) VALUES (?, ?, ?, ?, ?, ?, ?)",
          [citizenName, citizenPhone, autoEmail, autoPropertyTax, zoneValue, wardValue, hashedPassword]
        );

        derivedCitizenId = citizenResult.insertId;
      }

      finalCitizenId = derivedCitizenId;
    }

    const [result] = await db.query(
      "INSERT INTO complaints (citizen_id, citizen_name, citizen_phone, ward, zone, department, issue, description, priority, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [
        finalCitizenId,
        citizenName || null,
        citizenPhone || null,
        ward,
        complaintZone,
        department,
        issue,
        description || null,
        priority || "Medium",
        "Pending"
      ]
    );

    const [rows] = await db.query(
      "SELECT c.*, o.name AS assigned_officer_name FROM complaints c LEFT JOIN officers o ON c.assigned_to = o.id WHERE c.id = ?",
      [result.insertId]
    );

    res.status(201).json(rows[0]);
  } catch (err) {
    res.status(500).json({ message: "Failed to create complaint" });
  }
});

app.get("/api/complaints", async (req, res) => {
  const { citizenId, department } = req.query;

  try {
    let rows;
    if (citizenId) {
      [rows] = await db.query(
        "SELECT c.*, ct.email AS citizen_email, o.name AS assigned_officer_name FROM complaints c LEFT JOIN citizens ct ON c.citizen_id = ct.id LEFT JOIN officers o ON c.assigned_to = o.id WHERE c.citizen_id = ? ORDER BY COALESCE(c.updated_at, c.created_at) DESC, c.id DESC",
        [citizenId]
      );
    } else if (department) {
      [rows] = await db.query(
        "SELECT c.*, ct.email AS citizen_email, o.name AS assigned_officer_name FROM complaints c LEFT JOIN citizens ct ON c.citizen_id = ct.id LEFT JOIN officers o ON c.assigned_to = o.id WHERE c.department = ? ORDER BY COALESCE(c.updated_at, c.created_at) DESC, c.id DESC",
        [department]
      );
    } else {
      [rows] = await db.query(
        "SELECT c.*, ct.email AS citizen_email, o.name AS assigned_officer_name FROM complaints c LEFT JOIN citizens ct ON c.citizen_id = ct.id LEFT JOIN officers o ON c.assigned_to = o.id ORDER BY COALESCE(c.updated_at, c.created_at) DESC, c.id DESC"
      );
    }

    res.json(rows);
  } catch (err) {
    res.status(500).json({ message: "Failed to fetch complaints" });
  }
});

app.put("/api/complaints/:id/transfer", async (req, res) => {
  const { id } = req.params;
  const { department } = req.body;

  if (!department) {
    return res.status(400).json({ message: "Department is required" });
  }

  try {
    await db.query(
      "UPDATE complaints SET department = ?, status = ? WHERE id = ?",
      [department, "Transferred", id]
    );

    const [rows] = await db.query(
      "SELECT c.*, o.name AS assigned_officer_name FROM complaints c LEFT JOIN officers o ON c.assigned_to = o.id WHERE c.id = ?",
      [id]
    );

    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ message: "Failed to transfer complaint" });
  }
});

app.put("/api/complaints/:id/status", async (req, res) => {
  const { id } = req.params;
  const { status, suggestion } = req.body;

  if (!status) {
    return res.status(400).json({ message: "Status is required" });
  }

  try {
    if (status === "Resolved") {
      await db.query(
        "UPDATE complaints SET status = ?, suggestion = ?, updated_at = NOW(), resolved_at = NOW() WHERE id = ?",
        [status, suggestion || null, id]
      );
    } else {
      await db.query(
        "UPDATE complaints SET status = ?, suggestion = ?, updated_at = NOW() WHERE id = ?",
        [status, suggestion || null, id]
      );
    }

    const [rows] = await db.query(
      "SELECT c.*, o.name AS assigned_officer_name FROM complaints c LEFT JOIN officers o ON c.assigned_to = o.id WHERE c.id = ?",
      [id]
    );

    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ message: "Failed to update complaint status" });
  }
});

app.post(
  "/api/complaints/:id/proof",
  upload.single("proof"),
  async (req, res) => {
    const { id } = req.params;

    if (!req.file) {
      return res.status(400).json({ message: "Proof file is required" });
    }

    const relativePath = path.join("uploads", req.file.filename);

    try {
      await db.query(
        "UPDATE complaints SET proof_path = ?, status = ?, resolved_at = NOW(), updated_at = NOW() WHERE id = ?",
        [relativePath, "Resolved", id]
      );

      const [rows] = await db.query(
        "SELECT c.*, o.name AS assigned_officer_name FROM complaints c LEFT JOIN officers o ON c.assigned_to = o.id WHERE c.id = ?",
        [id]
      );

      res.json(rows[0]);
    } catch (err) {
      res.status(500).json({ message: "Failed to attach proof" });
    }
  }
);

app.put("/api/complaints/:id/feedback", async (req, res) => {
  const { id } = req.params;
  const { feedback } = req.body;

  try {
    await db.query(
      "UPDATE complaints SET feedback = ?, updated_at = NOW() WHERE id = ?",
      [feedback || null, id]
    );

    const [rows] = await db.query(
      "SELECT c.*, o.name AS assigned_officer_name FROM complaints c LEFT JOIN officers o ON c.assigned_to = o.id WHERE c.id = ?",
      [id]
    );

    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ message: "Failed to save feedback" });
  }
});

app.put("/api/complaints/:id/priority", async (req, res) => {
  const { id } = req.params;
  const { priority } = req.body;

  if (!priority) {
    return res.status(400).json({ message: "Priority is required" });
  }

  try {
    await db.query(
      "UPDATE complaints SET priority = ?, updated_at = NOW() WHERE id = ?",
      [priority, id]
    );

    const [rows] = await db.query(
      "SELECT c.*, o.name AS assigned_officer_name FROM complaints c LEFT JOIN officers o ON c.assigned_to = o.id WHERE c.id = ?",
      [id]
    );

    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ message: "Failed to update priority" });
  }
});

app.get("/api/citizens", async (req, res) => {
  try {
    const [citizens] = await db.query(
      `SELECT 
        c.id, 
        c.name, 
        c.phone, 
        c.email, 
        c.property_tax_number AS propertyTaxNumber, 
        c.zone, 
        c.ward, 
        c.created_at,
        (SELECT COUNT(*) FROM complaints WHERE citizen_id = c.id) AS complaintCount
      FROM citizens c 
      ORDER BY c.created_at DESC`
    );

    // Get Analytics
    const [totalRes] = await db.query("SELECT COUNT(*) as count FROM citizens");
    const [newThisMonthRes] = await db.query(
      "SELECT COUNT(*) as count FROM citizens WHERE created_at >= DATE_SUB(NOW(), INTERVAL 1 MONTH)"
    );
    const [activeThisMonthRes] = await db.query(
      "SELECT COUNT(DISTINCT citizen_id) as count FROM complaints WHERE created_at >= DATE_SUB(NOW(), INTERVAL 1 MONTH)"
    );
    const [avgComplaintsRes] = await db.query(
      "SELECT (SELECT COUNT(*) FROM complaints) / (SELECT COUNT(*) FROM citizens) as avg"
    );

    res.json({
      citizens,
      analytics: {
        totalCitizens: totalRes[0].count,
        newRegistrations: newThisMonthRes[0].count,
        activeThisMonth: activeThisMonthRes[0].count,
        avgComplaintsPerCitizen: parseFloat(avgComplaintsRes[0].avg || 0).toFixed(2)
      }
    });
  } catch (err) {
    res.status(500).json({ message: "Failed to fetch citizens" });
  }
});

app.get("/api/officers", async (req, res) => {
  try {
    const [officers] = await db.query(
      "SELECT id, name, username, password, email, phone, department, status, created_at FROM officers ORDER BY created_at DESC"
    );
    res.json(officers);
  } catch (err) {
    res.status(500).json({ message: "Failed to fetch officers" });
  }
});

app.post("/api/officers", async (req, res) => {
  const { name, username, password, email, phone, department } = req.body;

  if (!name || !username || !password || !email || !phone || !department) {
    return res.status(400).json({ message: "Missing required fields" });
  }

  try {
    const [existing] = await db.query(
      "SELECT id FROM officers WHERE username = ?",
      [username]
    );

    if (existing.length > 0) {
      return res.status(409).json({ message: "Username already exists" });
    }

    const [result] = await db.query(
      "INSERT INTO officers (name, username, password, email, phone, department) VALUES (?, ?, ?, ?, ?, ?)",
      [name, username, password, email, phone, department]
    );

    res.status(201).json({
      id: result.insertId,
      name,
      username,
      password,
      email,
      phone,
      department,
      status: "Active"
    });
  } catch (err) {
    res.status(500).json({ message: "Failed to create officer" });
  }
});

app.put("/api/officers/:id", async (req, res) => {
  const { id } = req.params;
  const { name, username, password, email, phone, department, status } = req.body;

  if (!name || !username || !password || !email || !phone || !department || !status) {
    return res.status(400).json({ message: "Missing required fields" });
  }

  try {
    // Check if username is already taken by another officer
    const [existing] = await db.query(
      "SELECT id FROM officers WHERE username = ? AND id != ?",
      [username, id]
    );

    if (existing.length > 0) {
      return res.status(409).json({ message: "Username already exists" });
    }

    await db.query(
      "UPDATE officers SET name = ?, username = ?, password = ?, email = ?, phone = ?, department = ?, status = ? WHERE id = ?",
      [name, username, password, email, phone, department, status, id]
    );

    res.json({
      id: parseInt(id),
      name,
      username,
      password,
      email,
      phone,
      department,
      status
    });
  } catch (err) {
    res.status(500).json({ message: "Failed to update officer" });
  }
});

app.put("/api/complaints/:id/assign", async (req, res) => {
  const { id } = req.params;
  const { officerId, priority } = req.body;

  try {
    await db.query(
      "UPDATE complaints SET assigned_to = ?, priority = ?, status = ?, updated_at = NOW() WHERE id = ?",
      [officerId || null, priority || "Medium", "In Progress", id]
    );

    const [rows] = await db.query(
      "SELECT c.*, o.name AS assigned_officer_name FROM complaints c LEFT JOIN officers o ON c.assigned_to = o.id WHERE c.id = ?",
      [id]
    );

    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ message: "Failed to assign complaint" });
  }
});

app.listen(port, () => {
  console.log(`Server running on port ${port}`);
});