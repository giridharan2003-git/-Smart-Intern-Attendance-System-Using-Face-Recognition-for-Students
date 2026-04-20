const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("api", {

  // LOGIN
  login: (loginType, username, password) =>
    ipcRenderer.invoke("login", loginType, username, password),

  // COLLEGES
  addCollege: (name) =>
    ipcRenderer.invoke("addCollege", name),

  getColleges: () =>
    ipcRenderer.invoke("getColleges"),

  getHolidayConfig: () =>
    ipcRenderer.invoke("getHolidayConfig"),

  // INTERNS
  addIntern: (data) =>
    ipcRenderer.invoke("addIntern", data),

  updateIntern: (id, data) =>
    ipcRenderer.invoke("updateIntern", id, data),

  getInterns: () =>
    ipcRenderer.invoke("getInterns"),

  deleteIntern: (id) =>
    ipcRenderer.invoke("deleteIntern", id),

  // ATTENDANCE
  getInternsByCollege: (id) =>
    ipcRenderer.invoke("getInternsByCollege", id),

  saveAttendanceBulk: (date, records, role) =>
    ipcRenderer.invoke("saveAttendanceBulk", date, records, role),

  saveAttendanceRangeBulk: (payload, role) =>
    ipcRenderer.invoke("saveAttendanceRangeBulk", payload, role),

  saveAttendanceEntries: (entries, role) =>
    ipcRenderer.invoke("saveAttendanceEntries", entries, role),

  // REPORTS
  getAttendanceReport: (filters) =>
    ipcRenderer.invoke("getAttendanceReport", filters),

  getSummaryReport: (filters) =>
    ipcRenderer.invoke("getSummaryReport", filters),

  exportDailyExcel: (filters) =>
    ipcRenderer.invoke("exportDailyExcel", filters),

  exportSummaryExcel: (filters) =>
    ipcRenderer.invoke("exportSummaryExcel", filters),

  exportReportPdf: (payload) =>
    ipcRenderer.invoke("exportReportPdf", payload),

  previewReport: (payload) =>
    ipcRenderer.invoke("previewReport", payload),

  // FACE
  saveDescriptor: (data) =>
    ipcRenderer.invoke("saveDescriptor", data),

  getDescriptors: (internId) =>
    ipcRenderer.invoke("getDescriptors", internId)
});
