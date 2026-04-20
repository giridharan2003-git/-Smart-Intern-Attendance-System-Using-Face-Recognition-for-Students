const {app,BrowserWindow,ipcMain,dialog} = require("electron");
const path = require("path");
const fs = require("fs");
const http = require("http");
const { URL } = require("url");
const appPkg = require("./package.json");

app.disableHardwareAcceleration();
app.commandLine.appendSwitch("disable-gpu");
app.commandLine.appendSwitch("disable-software-rasterizer");

const STARTUP_LOG_FILE = path.join(
  path.dirname(process.execPath || process.cwd()),
  "desktop-startup.log"
);

function appendStartupLog(message){
  try{
    const line = `[${new Date().toISOString()}] ${message}\n`;
    fs.appendFileSync(STARTUP_LOG_FILE, line, "utf8");
  }catch{
    // Ignore log write failures.
  }
}

appendStartupLog("main.js loaded");
process.on("uncaughtException", err=>{
  appendStartupLog(`uncaughtException: ${err && err.stack ? err.stack : err}`);
});
process.on("unhandledRejection", err=>{
  appendStartupLog(`unhandledRejection: ${err && err.stack ? err.stack : err}`);
});

function loadCmdEnvFile(filePath){
  try{
    if(!filePath || !fs.existsSync(filePath)) return;
    appendStartupLog(`Loading env file: ${filePath}`);
    const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
    for(const rawLine of lines){
      const line = String(rawLine || "").trim();
      if(!line || /^rem\b/i.test(line) || line.startsWith("@echo")) continue;
      if(!/^set\s+/i.test(line)) continue;

      let assignment = line.replace(/^set\s+/i, "").trim();
      if(assignment.startsWith('"') && assignment.endsWith('"') && assignment.length >= 2){
        assignment = assignment.slice(1, -1);
      }

      const eqIndex = assignment.indexOf("=");
      if(eqIndex === -1) continue;

      const key = assignment.slice(0, eqIndex).trim();
      const value = assignment.slice(eqIndex + 1);
      if(key){
        process.env[key] = value;
      }
    }
  }catch(err){
    appendStartupLog(`Failed to load env file ${filePath}: ${err && err.stack ? err.stack : err}`);
    console.error("Failed to load env file:", filePath, err && err.message ? err.message : err);
  }
}

[
  path.join(__dirname, "scripts", "server.env.cmd"),
  path.join(process.resourcesPath || "", "scripts", "server.env.cmd"),
  path.join(path.dirname(process.execPath || ""), "server.env.cmd"),
  path.join(path.dirname(process.execPath || ""), "scripts", "server.env.cmd"),
  path.join(process.cwd(), "scripts", "server.env.cmd")
].forEach(loadCmdEnvFile);

appendStartupLog(`APP_SERVER_ONLY=${process.env.APP_SERVER_ONLY || ""} ENABLE_LAN_SERVER=${process.env.ENABLE_LAN_SERVER || ""} DB_HOST=${process.env.DB_HOST || ""} DB_NAME=${process.env.DB_NAME || ""}`);

const service=require("./backend/service");
const attendanceService=require("./backend/attendanceService");
const reportService=require("./backend/reportService");
const { getHolidayConfig } = require("./backend/holidayConfig");
const { initDb } = require("./backend/initDb");
const { exportDailyExcel, exportSummaryExcel } = require("./backend/excelExport");

const SETTINGS_FILE = path.join(app.getPath("userData"), "settings.json");
const FRONTEND_DIR = path.join(__dirname, "frontend");
const LAN_HOST = process.env.APP_HOST || "0.0.0.0";
const LAN_PORT = Number(process.env.APP_PORT || 4317);

function isServerOnlyMode(){
  if(typeof process.env.APP_SERVER_ONLY !== "undefined"){
    return String(process.env.APP_SERVER_ONLY) === "1";
  }
  return Boolean(appPkg && appPkg.defaultServerOnly);
}

function readSettings(){
  try{
    if(!fs.existsSync(SETTINGS_FILE)) return {};
    const raw = fs.readFileSync(SETTINGS_FILE, "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  }catch{
    return {};
  }
}

function writeSettings(settings){
  try{
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings || {}, null, 2), "utf8");
  }catch(err){
    console.error("Failed to persist settings:", err && err.message ? err.message : err);
  }
}

async function ensureReportsBaseDir(){
  const current = readSettings();
  if(current.reportsBaseDir && fs.existsSync(current.reportsBaseDir)){
    return current.reportsBaseDir;
  }

  const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
  const chosen = await dialog.showOpenDialog(win, {
    title: "Select base folder for reports export",
    buttonLabel: "Use this folder",
    properties: ["openDirectory", "createDirectory"]
  });

  if(chosen.canceled || !chosen.filePaths || !chosen.filePaths[0]){
    return null;
  }

  const baseDir = chosen.filePaths[0];
  writeSettings({
    ...current,
    reportsBaseDir: baseDir
  });
  return baseDir;
}

function createWindow(){
  appendStartupLog("createWindow called");
  const win=new BrowserWindow({
    width:1200,
    height:700,
    webPreferences:{
      preload:path.join(__dirname,"preload.js"),
      contextIsolation:true
    }
  });

  win.once("ready-to-show", ()=>appendStartupLog("window ready-to-show"));
  win.webContents.on("did-fail-load", (event, code, description)=>{
    appendStartupLog(`did-fail-load: ${code} ${description}`);
  });
  win.webContents.on("render-process-gone", (event, details)=>{
    appendStartupLog(`render-process-gone: ${JSON.stringify(details)}`);
  });
  win.loadFile("frontend/login.html");
}

function authenticate(loginTypeOrUsername, usernameOrPassword, password){
  let loginType = "admin";
  let userInput = loginTypeOrUsername;
  let passInput = usernameOrPassword;

  if(typeof password !== "undefined"){
    const requestedRole = String(loginTypeOrUsername || "").toLowerCase();
    loginType = requestedRole === "student" ? "student" : "admin";
    userInput = usernameOrPassword;
    passInput = password;
  }

  const user = (userInput || "").trim();
  const pass = String(passInput || "");

  if(loginType === "admin"){
    const validAdminUser = process.env.APP_USER || "admin";
    const validAdminPass = process.env.APP_PASS || "admin123";
    if(user === validAdminUser && pass === validAdminPass){
      return {ok:true,role:"admin",message:"Login successful"};
    }
    return {ok:false,message:"Invalid admin username or password"};
  }

  const validStudentUser = process.env.APP_STUDENT_USER || "student";
  const validStudentPass = process.env.APP_STUDENT_PASS || "stu123";
  if(user === validStudentUser && pass === validStudentPass){
    return {ok:true,role:"student",message:"Login successful"};
  }

  return {ok:false,message:"Invalid student username or password"};
}

function sendJson(res, statusCode, payload){
  res.writeHead(statusCode, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload || {}));
}

async function getDbHealth(){
  try{
    await service.query("SELECT 1 AS ok");
    return {
      ok: true,
      host: process.env.DB_HOST || "127.0.0.1",
      port: Number(process.env.DB_PORT || 3306),
      database: process.env.DB_NAME || "hal_attendance"
    };
  }catch(err){
    return {
      ok: false,
      host: process.env.DB_HOST || "127.0.0.1",
      port: Number(process.env.DB_PORT || 3306),
      database: process.env.DB_NAME || "hal_attendance",
      error: err && err.message ? err.message : "DB connection failed"
    };
  }
}

function getMimeType(filePath){
  const ext = path.extname(filePath).toLowerCase();
  if(ext === ".html") return "text/html; charset=utf-8";
  if(ext === ".js") return "application/javascript; charset=utf-8";
  if(ext === ".css") return "text/css; charset=utf-8";
  if(ext === ".png") return "image/png";
  if(ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if(ext === ".ico") return "image/x-icon";
  if(ext === ".svg") return "image/svg+xml";
  if(ext === ".json") return "application/json; charset=utf-8";
  return "application/octet-stream";
}

function safeStaticPath(urlPath){
  const clean = decodeURIComponent(String(urlPath || "/")).replace(/^\/+/, "");
  const relative = clean || "login.html";
  const requested = path.normalize(relative);
  const fullPath = path.join(FRONTEND_DIR, requested);
  if(!fullPath.startsWith(FRONTEND_DIR)) return null;
  return fullPath;
}

function readJsonBody(req){
  return new Promise((resolve,reject)=>{
    let raw = "";
    req.on("data", chunk=>{
      raw += String(chunk || "");
      if(raw.length > 2 * 1024 * 1024){
        reject(new Error("Request body too large"));
      }
    });
    req.on("end", ()=>{
      if(!raw.trim()) return resolve({});
      try{
        resolve(JSON.parse(raw));
      }catch{
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

async function invokeApiChannel(channel, args, opts = {}){
  const isWeb = Boolean(opts.isWeb);
  if(channel === "login"){
    return authenticate(...args);
  }
  if(channel === "addCollege") return service.addCollege(args[0]);
  if(channel === "getColleges") return service.getColleges();
  if(channel === "getHolidayConfig") return getHolidayConfig();
  if(channel === "addIntern") return service.addIntern(args[0]);
  if(channel === "updateIntern") return service.updateIntern(args[0], args[1]);
  if(channel === "getInterns") return service.getInterns();
  if(channel === "deleteIntern") return service.deleteIntern(args[0]);
  if(channel === "saveDescriptor") return service.saveDescriptor(args[0]);
  if(channel === "getDescriptors") return service.getDescriptors(args[0]);
  if(channel === "getInternsByCollege") return attendanceService.getInternsByCollege(args[0]);

  if(channel === "saveAttendanceBulk"){
    const [date,records,role] = args;
    const effectiveRole = String(role || "admin").toLowerCase();
    if(effectiveRole === "student" && isPastDate(date)){
      return {ok:false,message:"Only admin can edit attendance for past dates"};
    }
    const hasLeave = Array.isArray(records) && records.some(r=>String(r?.status || "").toLowerCase() === "leave");
    if(hasLeave && effectiveRole !== "admin"){
      return {ok:false,message:"Only admin can mark Leave status"};
    }
    return attendanceService.saveAttendanceBulk(date,records);
  }

  if(channel === "saveAttendanceRangeBulk"){
    const [payload, role] = args;
    const effectiveRole = String(role || "admin").toLowerCase();
    if(effectiveRole !== "admin"){
      return {ok:false,message:"Only admin can run bulk attendance update"};
    }
    return attendanceService.saveAttendanceRangeBulk(payload || {});
  }

  if(channel === "saveAttendanceEntries"){
    const [entries, role] = args;
    const effectiveRole = String(role || "admin").toLowerCase();
    if(effectiveRole !== "admin"){
      return {ok:false,message:"Only admin can run manual bulk attendance update"};
    }
    return attendanceService.saveAttendanceEntries(Array.isArray(entries) ? entries : []);
  }

  if(channel === "getAttendanceReport"){
    return reportService.getAttendanceReport(args[0]);
  }
  if(channel === "getSummaryReport"){
    return reportService.getSummaryReport(args[0]);
  }

  if(channel === "exportDailyExcel"){
    const filters = args[0];
    const rows = await reportService.getAttendanceReport(filters);
    const baseDir = isWeb
      ? (process.env.REPORTS_BASE_DIR || __dirname)
      : await ensureReportsBaseDir();
    if(!baseDir){
      return { ok:false, message:"Export cancelled. Please select a reports folder." };
    }
    return exportDailyExcel(rows, filters, baseDir);
  }

  if(channel === "exportSummaryExcel"){
    const filters = args[0];
    const rows = await reportService.getSummaryReport(filters);
    const baseDir = isWeb
      ? (process.env.REPORTS_BASE_DIR || __dirname)
      : await ensureReportsBaseDir();
    if(!baseDir){
      return { ok:false, message:"Export cancelled. Please select a reports folder." };
    }
    return exportSummaryExcel(rows, filters, baseDir);
  }

  if(channel === "exportReportPdf"){
    const payload = args[0] || {};
    const type = payload.type;
    const filters = payload.filters || {};
    if(!type || !filters.from_date || !filters.to_date){
      return { ok:false, message:"Invalid PDF export payload" };
    }
    const rows = type === "daily"
      ? await reportService.getAttendanceReport(filters)
      : await reportService.getSummaryReport(filters);
    const baseDir = isWeb
      ? (process.env.REPORTS_BASE_DIR || __dirname)
      : await ensureReportsBaseDir();
    if(!baseDir){
      return { ok:false, message:"PDF export cancelled. Please select a reports folder." };
    }
    const { yearDir } = getYearFolder(filters.from_date, baseDir);
    const stamp = `${formatDateLabel(filters.from_date)}_${formatDateLabel(filters.to_date)}`;
    const collegeSuffix = getCollegeFileSuffix(filters);
    const fileName = type === "daily"
      ? `Load_Daily${collegeSuffix}_${stamp}.pdf`
      : `Load_Summary${collegeSuffix}_${stamp}.pdf`;
    const filePath = path.join(yearDir, fileName);

    if(isWeb){
      return { ok:false, message:"PDF export from browser mode is not enabled. Use Excel export or desktop app." };
    }

    const html = makePdfHtml(type, rows, filters, { showPreviewButton: false });
    const pdfWin = new BrowserWindow({
      show:false,
      webPreferences:{ sandbox:true }
    });

    await pdfWin.loadURL(`data:text/html;charset=UTF-8,${encodeURIComponent(html)}`);
    const pdfData = await pdfWin.webContents.printToPDF({
      landscape:false,
      printBackground:true,
      pageSize:"A4"
    });
    fs.writeFileSync(filePath, pdfData);
    pdfWin.close();
    return { ok:true, message:"PDF exported", filePath };
  }

  if(channel === "previewReport"){
    if(isWeb){
      return { ok:false, message:"Preview is available only in Electron app. Use export instead." };
    }
  }

  return { ok:false, message:`Unsupported API channel: ${channel}` };
}

function startLanServer(){
  const enabled = String(process.env.ENABLE_LAN_SERVER || "1") !== "0";
  appendStartupLog(`startLanServer enabled=${enabled} host=${LAN_HOST} port=${LAN_PORT}`);
  if(!enabled) return;

  const server = http.createServer(async (req,res)=>{
    try{
      const requestUrl = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
      const urlPath = requestUrl.pathname;

      if(req.method === "POST" && urlPath === "/api/invoke"){
        const body = await readJsonBody(req);
        const channel = String(body?.channel || "");
        const args = Array.isArray(body?.args) ? body.args : [];
        const data = await invokeApiChannel(channel, args, { isWeb:true });
        return sendJson(res, 200, data);
      }

      if(req.method === "GET" && urlPath === "/health"){
        const db = await getDbHealth();
        return sendJson(res, db.ok ? 200 : 503, {
          ok: db.ok,
          app: "InternTrack",
          lanPort: LAN_PORT,
          db
        });
      }

      if(urlPath === "/"){
        res.writeHead(302, { Location: "/login.html" });
        res.end();
        return;
      }

      const filePath = safeStaticPath(urlPath);
      if(!filePath || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()){
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Not Found");
        return;
      }

      res.writeHead(200, { "Content-Type": getMimeType(filePath), "Cache-Control": "no-cache" });
      fs.createReadStream(filePath).pipe(res);
    }catch(err){
      sendJson(res, 500, { ok:false, message: err && err.message ? err.message : "Server error" });
    }
  });

  server.listen(LAN_PORT, LAN_HOST, ()=>{
    appendStartupLog(`LAN server listening on ${LAN_HOST}:${LAN_PORT}`);
    console.log(`[LAN] InternTrack web access: http://127.0.0.1:${LAN_PORT}`);
    console.log(`[LAN] Use from other HAL systems: http://<server-ip>:${LAN_PORT}`);
  });

  server.on("error", err=>{
    appendStartupLog(`LAN server error: ${err && err.stack ? err.stack : err}`);
    console.error("[LAN] server error:", err && err.message ? err.message : err);
  });
}

app.whenReady().then(()=>{
  appendStartupLog("app.whenReady resolved");
  initDb();
  startLanServer();
  if(!isServerOnlyMode()){
    createWindow();
  }
  startAutoAbsentScheduler();
  appendStartupLog("startup sequence completed");
});

function toLocalYmd(d){
  const dt = d instanceof Date ? d : new Date(d);
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, "0");
  const day = String(dt.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

let lastAutoAbsentDate = null;

async function runAutoAbsentForPreviousDay(){
  const now = new Date();
  const prev = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const targetDate = toLocalYmd(prev);
  if(lastAutoAbsentDate === targetDate){
    return;
  }

  try{
    const res = await attendanceService.autoMarkAbsentForDate(targetDate);
    lastAutoAbsentDate = targetDate;
    console.log(`[auto-absent] ${res.message}; affected=${res.affectedRows}`);
  }catch(err){
    console.error("[auto-absent] failed:", err && err.message ? err.message : err);
  }
}

function startAutoAbsentScheduler(){
  runAutoAbsentForPreviousDay();
  setInterval(runAutoAbsentForPreviousDay, 60 * 1000);
}

ipcMain.handle("login",(e,loginTypeOrUsername,usernameOrPassword,password)=>{
  return authenticate(loginTypeOrUsername, usernameOrPassword, password);
});

function parseDateOnly(value){
  if(!value) return null;
  const raw = String(value).trim();
  if(!raw) return null;
  const only = raw.includes("T") ? raw.split("T")[0] : raw;
  const m = only.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if(!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function isPastDate(value){
  const d = parseDateOnly(value);
  if(!d) return false;
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return d < today;
}

ipcMain.handle("addCollege",(e,name)=>service.addCollege(name));
ipcMain.handle("getColleges",()=>service.getColleges());
ipcMain.handle("getHolidayConfig",()=>getHolidayConfig());
ipcMain.handle("addIntern",(e,data)=>service.addIntern(data));
ipcMain.handle("updateIntern",(e,id,data)=>service.updateIntern(id,data));
ipcMain.handle("getInterns",()=>service.getInterns());
ipcMain.handle("deleteIntern",(e,id)=>service.deleteIntern(id));
ipcMain.handle("saveDescriptor",(e,data)=>service.saveDescriptor(data));
ipcMain.handle("getDescriptors",(e,internId)=>service.getDescriptors(internId));

ipcMain.handle("getInternsByCollege",(e,id)=>
  attendanceService.getInternsByCollege(id)
);

ipcMain.handle("saveAttendanceBulk",(e,date,records,role)=>{
  const effectiveRole = String(role || "admin").toLowerCase();
  if(effectiveRole === "student" && isPastDate(date)){
    return {ok:false,message:"Only admin can edit attendance for past dates"};
  }
  const hasLeave = Array.isArray(records) && records.some(r=>String(r?.status || "").toLowerCase() === "leave");
  if(hasLeave && effectiveRole !== "admin"){
    return {ok:false,message:"Only admin can mark Leave status"};
  }
  return attendanceService.saveAttendanceBulk(date,records);
});

ipcMain.handle("saveAttendanceRangeBulk",(e,payload,role)=>{
  const effectiveRole = String(role || "admin").toLowerCase();
  if(effectiveRole !== "admin"){
    return {ok:false,message:"Only admin can run bulk attendance update"};
  }

  const status = String(payload?.status || "").toLowerCase();
  if(status === "leave" && effectiveRole !== "admin"){
    return {ok:false,message:"Only admin can mark Leave status"};
  }

  return attendanceService.saveAttendanceRangeBulk(payload || {});
});

ipcMain.handle("saveAttendanceEntries",(e,entries,role)=>{
  const effectiveRole = String(role || "admin").toLowerCase();
  if(effectiveRole !== "admin"){
    return {ok:false,message:"Only admin can run manual bulk attendance update"};
  }

  const list = Array.isArray(entries) ? entries : [];
  for(const item of list){
    if(effectiveRole === "student" && isPastDate(item?.date)){
      return {ok:false,message:"Only admin can edit attendance for past dates"};
    }
    const status = String(item?.status || "").toLowerCase();
    if(status === "leave" && effectiveRole !== "admin"){
      return {ok:false,message:"Only admin can mark Leave status"};
    }
  }

  return attendanceService.saveAttendanceEntries(list);
});

ipcMain.handle("getAttendanceReport",(e,f)=>
  reportService.getAttendanceReport(f)
);

ipcMain.handle("getSummaryReport",(e,f)=>
  reportService.getSummaryReport(f)
);

ipcMain.handle("exportDailyExcel",async (e,f)=>{
  const rows = await reportService.getAttendanceReport(f);
  const baseDir = await ensureReportsBaseDir();
  if(!baseDir){
    return { ok:false, message:"Export cancelled. Please select a reports folder." };
  }
  return await exportDailyExcel(rows, f, baseDir);
});

ipcMain.handle("exportSummaryExcel",async (e,f)=>{
  const rows = await reportService.getSummaryReport(f);
  const baseDir = await ensureReportsBaseDir();
  if(!baseDir){
    return { ok:false, message:"Export cancelled. Please select a reports folder." };
  }
  return await exportSummaryExcel(rows, f, baseDir);
});

function getYearFolder(dateStr, baseRoot){
  const year = Number(String(dateStr).slice(0,4)) || new Date().getFullYear();
  const root = baseRoot || __dirname;
  const reportsDir = path.join(root, "reports");
  if(!fs.existsSync(reportsDir)) fs.mkdirSync(reportsDir, { recursive:true });
  const yearDir = path.join(reportsDir, String(year));
  if(!fs.existsSync(yearDir)) fs.mkdirSync(yearDir, { recursive:true });
  return { yearDir };
}

function formatDateLabel(dateStr){
  if(!dateStr) return "";
  const only = String(dateStr).includes("T") ? String(dateStr).split("T")[0] : String(dateStr);
  const [y,m,d] = only.split("-");
  if(y && m && d) return `${d}-${m}-${y}`;
  return only;
}

function sanitizeFilePart(value){
  return String(value || "")
    .trim()
    .replace(/[\\/:*?"<>|]/g, "")
    .replace(/\s+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function getCollegeFileSuffix(filters){
  const collegeId = String(filters?.college_id || "ALL").trim().toUpperCase();
  if(collegeId === "ALL") return "";
  const rawName = filters?.college_name || filters?.college_id || "";
  const clean = sanitizeFilePart(rawName);
  return clean ? `_${clean}` : "";
}

function getLogoDataUri(){
  const candidates = [
    path.join(__dirname, "frontend", "assets", "logo.png"),
    path.join(__dirname, "assets", "logo.png")
  ];
  const logoPath = candidates.find(p=>fs.existsSync(p));
  if(!logoPath) return "";
  const b64 = fs.readFileSync(logoPath).toString("base64");
  return `data:image/png;base64,${b64}`;
}

function formatDbDateToDisplay(value){
  if(!value) return "-";
  const only = String(value).includes("T") ? String(value).split("T")[0] : String(value);
  const [y,m,d] = only.split("-");
  if(y && m && d) return `${d}/${m}/${y}`;
  return String(value);
}

function makePdfHtml(type, rows, filters, opts = {}){
  const { showPreviewButton = false } = opts;
  const title = type === "daily" ? "Daily Attendance Report" : "Summary Attendance Report";
  const fromLabel = formatDateLabel(filters.from_date);
  const toLabel = formatDateLabel(filters.to_date);
  const logoDataUri = getLogoDataUri();

  let head = "";
  let body = "";

  if(type === "daily"){
    head = "<tr><th>Date</th><th>Name</th><th>College</th><th>Status</th></tr>";
    body = rows.map(r=>
      `<tr><td>${formatDbDateToDisplay(r.date)}</td><td>${r.name}</td><td>${r.college_name}</td><td>${r.status}</td></tr>`
    ).join("");
  }else{
    head = "<tr><th>Name</th><th>USN</th><th>College</th><th>Duration</th><th>Present</th><th>Absent</th><th>Leave</th><th>Days Remaining</th></tr>";
    body = rows.map(r=>
      `<tr><td>${r.name || "-"}</td><td>${r.usn || "-"}</td><td>${r.college_name || "-"}</td><td>${r.duration || "-"}</td><td>${r.present_days || 0}</td><td>${r.absent_days || 0}</td><td>${r.leave_days || 0}</td><td>${Number(r.days_remaining || 0)} days</td></tr>`
    ).join("");
  }

  return `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8" />
      <style id="pageStyle">@page { size: A4 portrait; margin: 14mm; }</style>
      <style>
        body { font-family: Arial, sans-serif; margin: 20px; }
        .top { display:flex; align-items:center; justify-content:space-between; margin-bottom: 12px; }
        .brand { display:flex; align-items:center; gap:12px; }
        .brand img { width: 120px; height:auto; object-fit:contain; }
        h2 { margin: 0 0 6px 0; }
        p { margin: 0 0 10px 0; }
        .preview-actions { margin-bottom: 12px; display:flex; gap:8px; align-items:center; flex-wrap: wrap; }
        .preview-actions button { padding: 8px 12px; border: none; background:#0b5ed7; color:#fff; border-radius: 6px; cursor:pointer; }
        .preview-actions .secondary { background:#111; }
        table { width: 100%; border-collapse: collapse; font-size: 12px; }
        th, td { border: 1px solid #777; padding: 7px; text-align: left; }
        th { background: #efefef; }
        @media print { .preview-actions { display:none; } }
      </style>
    </head>
    <body>
      ${showPreviewButton ? `<div class="preview-actions"><button class="secondary" onclick="setOrientation('portrait')">Portrait</button><button class="secondary" onclick="setOrientation('landscape')">Landscape</button><button onclick="window.print()">Print / Save as PDF</button><span id="oriLabel">Current: Portrait</span></div>` : ""}
      <div class="top">
        <div class="brand">
          ${logoDataUri ? `<img src="${logoDataUri}" alt="HAL Logo" />` : ""}
          <h2>${title}</h2>
        </div>
      </div>
      <p>From: ${fromLabel} | To: ${toLabel}</p>
      <table>
        <thead>${head}</thead>
        <tbody>${body || "<tr><td colspan='8'>No records found.</td></tr>"}</tbody>
      </table>
      ${showPreviewButton ? `<script>
        function setOrientation(mode){
          const pageStyle = document.getElementById('pageStyle');
          if(pageStyle){
            pageStyle.textContent = '@page { size: A4 ' + mode + '; margin: 14mm; }';
          }
          const lbl = document.getElementById('oriLabel');
          if(lbl){
            lbl.textContent = 'Current: ' + (mode === 'landscape' ? 'Landscape' : 'Portrait');
          }
        }
      </script>` : ""}
    </body>
    </html>
  `;
}

ipcMain.handle("exportReportPdf",async (e,payload)=>{
  const { type, filters } = payload || {};
  if(!type || !filters?.from_date || !filters?.to_date){
    return { ok:false, message:"Invalid PDF export payload" };
  }

  const rows = type === "daily"
    ? await reportService.getAttendanceReport(filters)
    : await reportService.getSummaryReport(filters);

  const baseDir = await ensureReportsBaseDir();
  if(!baseDir){
    return { ok:false, message:"PDF export cancelled. Please select a reports folder." };
  }
  const { yearDir } = getYearFolder(filters.from_date, baseDir);
  const stamp = `${formatDateLabel(filters.from_date)}_${formatDateLabel(filters.to_date)}`;
  const collegeSuffix = getCollegeFileSuffix(filters);
  const fileName = type === "daily"
    ? `Load_Daily${collegeSuffix}_${stamp}.pdf`
    : `Load_Summary${collegeSuffix}_${stamp}.pdf`;
  const filePath = path.join(yearDir, fileName);

  const html = makePdfHtml(type, rows, filters, { showPreviewButton: false });

  const pdfWin = new BrowserWindow({
    show:false,
    webPreferences:{ sandbox:true }
  });

  await pdfWin.loadURL(`data:text/html;charset=UTF-8,${encodeURIComponent(html)}`);
  const pdfData = await pdfWin.webContents.printToPDF({
    landscape:false,
    printBackground:true,
    pageSize:"A4"
  });
  fs.writeFileSync(filePath, pdfData);
  pdfWin.close();

  return { ok:true, message:"PDF exported", filePath };
});

ipcMain.handle("previewReport",async (e,payload)=>{
  const { type, filters } = payload || {};
  if(!type || !filters?.from_date || !filters?.to_date){
    return { ok:false, message:"Invalid preview payload" };
  }

  const rows = type === "daily"
    ? await reportService.getAttendanceReport(filters)
    : await reportService.getSummaryReport(filters);

  const html = makePdfHtml(type, rows, filters, { showPreviewButton: true });

  const previewWin = new BrowserWindow({
    width: 1000,
    height: 800,
    webPreferences: { sandbox:true }
  });
  await previewWin.loadURL(`data:text/html;charset=UTF-8,${encodeURIComponent(html)}`);
  return { ok:true, message:"Preview opened" };
});


