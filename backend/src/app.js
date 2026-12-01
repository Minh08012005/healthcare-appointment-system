const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "../../.env") });

const express = require("express");
const cors = require("cors");
const routes = require("./routes");

const parseCorsOrigins = (raw) => {
  if (!raw || !raw.trim()) return ["http://localhost:5173"];
  return raw
    .split(",")
    .map((origin) => origin.trim().replace(/\/+$/, ""))
    .filter((origin) => origin && origin !== "*");
};

const allowedOrigins = parseCorsOrigins(process.env.CORS_ORIGINS);

const app = express();

app.use(
  cors({
    origin(origin, callback) {
      // Cho phép request không có Origin header (health check, curl, server-to-server)
      if (!origin) return callback(null, true);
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

module.exports = app;