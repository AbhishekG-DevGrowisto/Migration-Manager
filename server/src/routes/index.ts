import { Router } from "express";
import * as dashboard from "../controllers/dashboard.controller.js";
import * as files from "../controllers/file.controller.js";
import * as mapping from "../controllers/mapping.controller.js";
import * as metafields from "../controllers/metafield.controller.js";
import * as metaobjects from "../controllers/metaobject.controller.js";
import * as pkg from "../controllers/package.controller.js";
import * as projects from "../controllers/project.controller.js";
import { prepareUpload, uploadSingle } from "../middleware/upload.js";

export const apiRouter = Router();

apiRouter.get("/health", (_req, res) => {
  res.json({ data: { status: "ok" } });
});

apiRouter.get("/dashboard/stats", dashboard.stats);

apiRouter.get("/projects", projects.list);
apiRouter.post("/projects", projects.create);
apiRouter.get("/projects/:id", projects.get);
apiRouter.patch("/projects/:id", projects.update);
apiRouter.delete("/projects/:id", projects.remove);

apiRouter.get("/projects/:id/files", files.list);
apiRouter.post("/projects/:id/files", prepareUpload, uploadSingle, files.create);
apiRouter.get("/projects/:id/files/:fileId", files.get);
apiRouter.get("/projects/:id/files/:fileId/preview", files.preview);
apiRouter.post("/projects/:id/files/:fileId/reparse", files.reparse);
apiRouter.delete("/projects/:id/files/:fileId", files.remove);

apiRouter.get("/shopify-fields", mapping.fields);
apiRouter.get("/projects/:id/files/:fileId/mapping", mapping.get);
apiRouter.put("/projects/:id/files/:fileId/mapping/column", mapping.updateColumn);
apiRouter.post("/projects/:id/files/:fileId/mapping/approve", mapping.approve);
apiRouter.post("/projects/:id/files/:fileId/mapping/reset", mapping.reset);
apiRouter.post("/projects/:id/files/:fileId/analysis/refresh", mapping.refresh);

apiRouter.get("/metafield-types", metafields.types);
apiRouter.get("/projects/:id/files/:fileId/metafields", metafields.get);
apiRouter.post("/projects/:id/files/:fileId/metafields/bulk", metafields.bulk);
apiRouter.post("/projects/:id/files/:fileId/metafields/reset", metafields.reset);
apiRouter.put("/projects/:id/files/:fileId/metafields/:defId", metafields.update);

apiRouter.get("/projects/:id/files/:fileId/metaobjects", metaobjects.get);
apiRouter.post("/projects/:id/files/:fileId/metaobjects/reset", metaobjects.reset);
apiRouter.put("/projects/:id/files/:fileId/metaobjects/:moId", metaobjects.update);
apiRouter.get("/projects/:id/files/:fileId/metaobjects/:moId/entries", metaobjects.entries);

apiRouter.put("/projects/:id/files/:fileId/settings", pkg.settings);
apiRouter.get("/projects/:id/files/:fileId/products", pkg.products);
apiRouter.get("/projects/:id/files/:fileId/validation", pkg.validation);
apiRouter.post("/projects/:id/files/:fileId/validation/run", pkg.validate);
apiRouter.get("/projects/:id/files/:fileId/validation/issues", pkg.issues);
apiRouter.get("/projects/:id/files/:fileId/package", pkg.packageInfo);
apiRouter.post("/projects/:id/files/:fileId/package", pkg.generate);
apiRouter.get("/projects/:id/files/:fileId/package/download", pkg.download);
apiRouter.get("/projects/:id/files/:fileId/package/files/:name", pkg.downloadFile);
