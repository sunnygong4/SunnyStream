const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const fs = require("fs");
const path = require("path");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const MOVIES_DIR = path.join(__dirname, "movies");
const PORT = process.env.PORT || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "cinema123";

if (!fs.existsSync(MOVIES_DIR)) fs.mkdirSync(MOVIES_DIR);

const VIDEO_EXTENSIONS = new Set([".mp4", ".mkv", ".webm", ".avi", ".mov"]);

const state = {
  currentMovie: null,
  playing: false,
  currentTime: 0,
  lastSyncAt: Date.now(),
};

function getMovies() {
  return fs
    .readdirSync(MOVIES_DIR)
    .filter((f) => VIDEO_EXTENSIONS.has(path.extname(f).toLowerCase()))
    .sort();
}

function getCurrentTime() {
  if (!state.playing) return state.currentTime;
  return state.currentTime + (Date.now() - state.lastSyncAt) / 1000;
}

function updateState(patch) {
  state.currentTime = getCurrentTime();
  state.lastSyncAt = Date.now();
  Object.assign(state, patch);
}

// --- API ---

app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

app.get("/api/movies", (_req, res) => res.json(getMovies()));

app.get("/api/state", (_req, res) =>
  res.json({
    currentMovie: state.currentMovie,
    playing: state.playing,
    currentTime: getCurrentTime(),
  })
);

app.post("/api/admin/login", (req, res) => {
  if (req.body.password === ADMIN_PASSWORD) return res.json({ ok: true });
  res.status(401).json({ error: "Wrong password" });
});

// --- Video streaming with range requests ---

app.get("/video/:filename", (req, res) => {
  const filePath = path.join(MOVIES_DIR, path.basename(req.params.filename));
  if (!fs.existsSync(filePath)) return res.status(404).send("Not found");

  const stat = fs.statSync(filePath);
  const fileSize = stat.size;
  const range = req.headers.range;

  const ext = path.extname(filePath).toLowerCase();
  const mimeTypes = {
    ".mp4": "video/mp4",
    ".webm": "video/webm",
    ".mkv": "video/x-matroska",
    ".avi": "video/x-msvideo",
    ".mov": "video/quicktime",
  };
  const contentType = mimeTypes[ext] || "video/mp4";

  if (range) {
    const parts = range.replace(/bytes=/, "").split("-");
    const start = parseInt(parts[0], 10);
    const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
    const chunkSize = end - start + 1;

    res.writeHead(206, {
      "Content-Range": `bytes ${start}-${end}/${fileSize}`,
      "Accept-Ranges": "bytes",
      "Content-Length": chunkSize,
      "Content-Type": contentType,
    });
    fs.createReadStream(filePath, { start, end }).pipe(res);
  } else {
    res.writeHead(200, {
      "Content-Length": fileSize,
      "Content-Type": contentType,
    });
    fs.createReadStream(filePath).pipe(res);
  }
});

// --- WebSocket sync ---

io.on("connection", (socket) => {
  socket.emit("sync", {
    currentMovie: state.currentMovie,
    playing: state.playing,
    currentTime: getCurrentTime(),
  });

  socket.on("admin:select", ({ movie, password }) => {
    if (password !== ADMIN_PASSWORD) return;
    updateState({ currentMovie: movie, playing: false, currentTime: 0 });
    io.emit("sync", { currentMovie: movie, playing: false, currentTime: 0 });
  });

  socket.on("admin:play", ({ password }) => {
    if (password !== ADMIN_PASSWORD) return;
    updateState({ playing: true });
    io.emit("sync", { currentMovie: state.currentMovie, playing: true, currentTime: getCurrentTime() });
  });

  socket.on("admin:pause", ({ password }) => {
    if (password !== ADMIN_PASSWORD) return;
    updateState({ playing: false });
    io.emit("sync", { currentMovie: state.currentMovie, playing: false, currentTime: getCurrentTime() });
  });

  socket.on("admin:seek", ({ time, password }) => {
    if (password !== ADMIN_PASSWORD) return;
    updateState({ currentTime: time });
    io.emit("sync", { currentMovie: state.currentMovie, playing: state.playing, currentTime: time });
  });

  socket.on("requestSync", () => {
    socket.emit("sync", {
      currentMovie: state.currentMovie,
      playing: state.playing,
      currentTime: getCurrentTime(),
    });
  });
});

server.listen(PORT, () => {
  console.log(`SunnyStream running on http://localhost:${PORT}`);
  console.log(`Movies directory: ${MOVIES_DIR}`);
  console.log(`Admin password: ${ADMIN_PASSWORD}`);
});
