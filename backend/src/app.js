const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "../../.env") });

const express = require("express");
const cors = require("cors");
const routes = require("./routes");

const isProductionEnv = () =>
  String(process.env.NODE_ENV || "").trim().toLowerCase() === "production";

const parseCorsOrigins = (raw, { isProduction = isProductionEnv() } = {}) => {
  const trimmed = String(raw || "").trim();
  if (!trimmed) {
    return isProduction ? [] : ["http://localhost:5173"];
  }
  return trimmed
    .split(",")
    .map((origin) => origin.trim().replace(/\/+$/, ""))
    .filter((origin) => {
      if (!origin || origin === "*") return false;
      try {
        const parsed = new URL(origin);
        return parsed.protocol === "http:" || parsed.protocol === "https:";
      } catch {
        return false;
      }
    });
};

const app = express();
app.set("trust proxy", 1);

app.use(
  cors({
    origin(origin, callback) {
      // Cho phép request không có Origin header (health check, curl, server-to-server)
      if (!origin) return callback(null, true);
      const allowedOrigins = parseCorsOrigins(process.env.CORS_ORIGINS);
      return callback(null, allowedOrigins.includes(origin));
    },
  })
);
app.use(express.json());

app.get("/", (req, res) => {
  res.json({
    message: "Healthcare Appointment System API is running",
  });
});

app.use("/api", routes);

app.use((req, res) => {
  res.status(404).json({ success: false, message: "API không tồn tại" });
});

app.parseCorsOrigins = parseCorsOrigins;

module.exports = app;