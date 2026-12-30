import { app } from "electron";
import { applyEarlyLinuxWaylandBootstrap } from "./desktopLinuxWaylandBootstrap.js";

applyEarlyLinuxWaylandBootstrap(app);
