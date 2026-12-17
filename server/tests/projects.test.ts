import fs from "node:fs";
import path from "node:path";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv } from "./helpers.js";

let env: Awaited<ReturnType<typeof createTestEnv>>;
let app: import("express").Express;
let projectsRoot: string;

beforeAll(async () => {
  env = await createTestEnv();
  app = env.app;
  projectsRoot = env.paths.PROJECTS_ROOT;
});

afterAll(() => env.cleanup());

describe("projects API", () => {
  let id: string;

  it("health check works", async () => {
    const res = await request(app).get("/api/health");
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe("ok");
  });

  it("creates a project and its isolated storage folders", async () => {
    const res = await request(app)
      .post("/api/projects")
      .send({ name: "  Acme Store  ", description: "Test", sourcePlatform: "WooCommerce" });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      name: "Acme Store",
      status: "DRAFT",
      currentStep: "UPLOAD",
      sourcePlatform: "WooCommerce",
    });
    id = res.body.data.id;
    for (const sub of ["original", "processed", "exports"]) {
      expect(fs.existsSync(path.join(projectsRoot, id, sub))).toBe(true);
    }
  });

  it("rejects an empty name", async () => {
    const res = await request(app).post("/api/projects").send({ name: "   " });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toBe("Validation failed");
  });

  it("rejects a duplicate name (case-insensitive)", async () => {
    const res = await request(app).post("/api/projects").send({ name: "ACME store" });
    expect(res.status).toBe(409);
  });

  it("rejects malformed JSON", async () => {
    const res = await request(app)
      .post("/api/projects")
      .set("Content-Type", "application/json")
      .send("{bad");
    expect(res.status).toBe(400);
  });

  it("lists, searches and filters projects", async () => {
    expect((await request(app).get("/api/projects")).body.data).toHaveLength(1);
    expect((await request(app).get("/api/projects?search=acme")).body.data).toHaveLength(1);
    expect((await request(app).get("/api/projects?search=zzz")).body.data).toHaveLength(0);
    expect((await request(app).get("/api/projects?status=READY")).body.data).toHaveLength(0);
    expect((await request(app).get("/api/projects?status=BOGUS")).status).toBe(400);
  });

  it("gets one project; 404 for unknown, 400 for malformed id", async () => {
    expect((await request(app).get(`/api/projects/${id}`)).body.data.id).toBe(id);
    expect((await request(app).get("/api/projects/clzzzzzzzzzzzzzzzzzzzzzzz")).status).toBe(404);
    expect((await request(app).get("/api/projects/..%2F..%2Fx")).status).toBe(400);
  });

  it("updates a project", async () => {
    const res = await request(app)
      .patch(`/api/projects/${id}`)
      .send({ description: "Updated", status: "IN_PROGRESS" });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ description: "Updated", status: "IN_PROGRESS" });
    expect((await request(app).patch(`/api/projects/${id}`).send({})).status).toBe(400);
    expect((await request(app).patch(`/api/projects/${id}`).send({ status: "NOPE" })).status).toBe(400);
  });

  it("reports dashboard stats", async () => {
    const res = await request(app).get("/api/dashboard/stats");
    expect(res.body.data.total).toBe(1);
    expect(res.body.data.byStatus.IN_PROGRESS).toBe(1);
    expect(res.body.data.recent).toHaveLength(1);
  });

  it("archives and restores a project", async () => {
    const archived = await request(app).patch(`/api/projects/${id}`).send({ archived: true });
    expect(archived.body.data.archivedAt).not.toBeNull();
    expect((await request(app).get("/api/projects")).body.data).toHaveLength(0);
    expect((await request(app).get("/api/projects?archived=true")).body.data).toHaveLength(1);
    // name is free again while archived
    const reuse = await request(app).post("/api/projects").send({ name: "Acme Store" });
    expect(reuse.status).toBe(201);
    // restoring now conflicts with the active project of the same name
    expect((await request(app).patch(`/api/projects/${id}`).send({ archived: false })).status).toBe(409);
    await request(app).delete(`/api/projects/${reuse.body.data.id}`);
    const restored = await request(app).patch(`/api/projects/${id}`).send({ archived: false });
    expect(restored.body.data.archivedAt).toBeNull();
  });

  it("deletes a project and removes its storage folder", async () => {
    const res = await request(app).delete(`/api/projects/${id}`);
    expect(res.status).toBe(204);
    expect(fs.existsSync(path.join(projectsRoot, id))).toBe(false);
    expect((await request(app).get(`/api/projects/${id}`)).status).toBe(404);
    expect((await request(app).delete(`/api/projects/${id}`)).status).toBe(404);
  });

  it("returns JSON 404 for unknown routes", async () => {
    const res = await request(app).get("/api/nope");
    expect(res.status).toBe(404);
  });
});
