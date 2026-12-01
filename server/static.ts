import express, { type Express } from "express";
import fs from "fs";
import path from "path";

export function serveStatic(app: Express) {
  const distPath = path.resolve(__dirname, "public");
  if (!fs.existsSync(distPath)) {
    throw new Error(
      `Could not find the build directory: ${distPath}, make sure to build the client first`,
    );
  }

  app.get("/", (_req, res) => res.redirect("/3d/"));
  app.use("/3d", express.static(distPath));
  app.get("/3d/{*path}", (req, res, next) => {
    if (path.extname(req.path)) return next();
    res.sendFile(path.resolve(distPath, "index.html"));
  });
}
