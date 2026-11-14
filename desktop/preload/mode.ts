/** Restaurant mode page bridge (V6 increment 16): what the page shows, and the person's choice (validated in main). */
import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("aharosMode", {
  info: () => ipcRenderer.invoke("mode:info"),
  choose: (choice: unknown) => ipcRenderer.invoke("mode:choose", choice),
});
