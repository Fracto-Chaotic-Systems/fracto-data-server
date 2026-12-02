import {
  handle_world_notes,
  require_world_notes_origin,
} from "./handlers/world_notes.js";
import { handle_data_request } from "./handlers/data_requests/handler.js";
import { require_data_editor } from "@fracto/sdk/utils/PrivateEditorAuthorization.js";
import { handle_wordnet_mappings } from "./handlers/wordnet_mappings.js";
import express from "express";
import { create_table_transfer_router } from "./handlers/table_transfer.js";
import { create_database_sync_router, create_sync_peer_router } from "./handlers/database_sync.js";
import { create_environment_registry_router } from "./environment/routes.js";
import { create_component_router } from "./components/routes.js";
import chalk from "chalk";
import path from "path";
import { require_administrator } from "@fracto/sdk/utils/AdminAuthorization.js";
import {
  require_enabled_user_if_configured,
  require_internal_service,
} from "@fracto/sdk/utils/ServiceAuthorization.js";

const FRACTO_DATA_PORT = Number(process.env.FRACTO_DATA_PORT || 3002);

import { handle_main_status } from "./handlers/status.js";
import { handle_health } from "./handlers/health.js";
import { handle_logs } from "./handlers/logs.js";
import {
  handle_put_radial_point,
  handle_radian_data,
} from "./handlers/radial_points.js";
import { handle_fracto_calc } from "./handlers/fracto_calc.js";
import { handle_farey_sequence } from "./handlers/utils.js";
import {
  handle_minibrot_rays_get,
  handle_minibrot_rays_put,
} from "./handlers/minibrot_ray_paths.js";
import { handle_minibrot, handle_minibrots } from "./handlers/minibrots.js";
import { handle_minibrot_terrain_region } from "./handlers/minibrot_terrain_region.js";
import { handle_asset, handle_assets } from "./handlers/handle_asset.js";
import { handle_video } from "./handlers/handle_video.js";
import { handle_video_get } from "./handlers/handle_video_get.js";
import { handle_video_update } from "./handlers/handle_video_update.js";
import { handle_backup } from "./handlers/handle_backup.js";
import { handle_query } from "./handlers/handle_query.js";
import {
  handle_login_event,
  handle_session_user,
  handle_login_events,
  create_user_bootstrap_route,
  create_user_upsert_route,
  handle_user_update,
  handle_users,
} from "./handlers/handle_users.js";
import { handle_ensure_table } from "./handlers/handle_ensure_table.js";
import {
  handle_automation,
  handle_automation_create,
} from "./handlers/handle_automation.js";
import { initialize_automation_table } from "./handlers/initialize_automation.js";
import { initialize_user_tables } from "./handlers/initialize_users.js";
import {
  initialize_logistic_map_span_catalog,
  initialize_logistic_map_span_review_sample,
} from "./handlers/logistic_map/initialize_span_catalog.js";
import { handle_claim_automation } from "./handlers/claim_automation.js";
import { handle_automation_update } from "./handlers/handle_automation_update.js";
import { handle_solve } from "./handlers/solve.js";
import { handle_hyper_complex_buffer } from "./handlers/hyper-complex.js";
import { handle_tiles } from "./handlers/handle_tiles.js";
import {
  handle_orbital,
  handle_orbitals,
  handle_seed_survey_job,
  handle_seed_survey_start,
} from "./handlers/handle_orbital.js";
import { handle_circuitry } from "./handlers/handle_circuitry.js";
import { handle_orbital_discovery } from "./handlers/handle_orbital_discovery.js";
import {
  handle_orbital_spectrum,
  handle_orbital_pyramid,
} from "./handlers/handle_orbital_spectrum.js";
import { handle_orbital_newton } from "./handlers/handle_orbital_newton.js";
import { create_orbital_data_router } from "./handlers/orbital_data_routes.js";
import {
  handle_logistic_map_job_status,
  handle_logistic_map_level_one_start,
} from "./handlers/logistic_map/handle_level_one.js";
import { handle_tile_coverage } from "./handlers/handle_coverage.js";
import { handle_tile, handle_tile_get } from "./handlers/handle_tile.js";
import {
  handle_lore_categories,
  handle_lore_content,
  handle_lore_storage,
  handle_lore_content_list,
} from "./handlers/handle_lore.js";

export const SEPARATOR = path.sep;

export const app = express();

app.use((req, res, next) => {
  const origin = req.headers.origin;
  const ui_origin =
    process.env.FRACTO_UI_ORIGIN ||
    `http://localhost:${process.env.FRACTO_UI_PORT || 3006}`;
  const credentialed =
    origin &&
    (origin === ui_origin || process.env.FRACTO_ALLOW_CORS_ALL === "true");
  res.setHeader("Access-Control-Allow-Origin", credentialed ? origin : "*");
  res.vary("Origin");
  if (credentialed) res.setHeader("Access-Control-Allow-Credentials", "true");
  res.setHeader(
    "Access-Control-Allow-Methods",
    "GET, POST, PUT, DELETE, OPTIONS",
  ); // Specify allowed methods
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, X-Requested-With",
  );
  if (req.method === "OPTIONS") return res.status(204).end();
  next();
});

// Automation jobs may contain thousands of shortcodes. Keep this configurable
// for installations with larger or stricter request-size requirements.
const json_body_limit = process.env.FRACTO_JSON_BODY_LIMIT || "25mb";
// Internal registration authenticates before parsing; never expose it via generic query routes.
app.use("/internal/environment-assets", create_environment_registry_router());
app.use("/component-documents", create_component_router());
app.use("/internal/database-sync-peer", require_internal_service, create_sync_peer_router());
app.use("/internal/table-transfer", require_internal_service, create_table_transfer_router());
app.use("/internal/database-sync", require_internal_service, express.json({ limit: "16kb" }), create_database_sync_router());
// Selection-time geometry for a large catalog family uses the chunk-backed cache.
// An explicit installation-wide limit still takes precedence.
app.use(
  "/orbital-data/:id/ray-paths",
  express.json({ limit: process.env.FRACTO_JSON_BODY_LIMIT || "96mb" }),
);
app.use(express.json({ limit: json_body_limit })); // For application/json
app.use(express.urlencoded({ extended: true })); // For application/x-www-form-urlencoded

// Start the server and listen for incoming requests
await initialize_automation_table().catch((error) => {
  console.error(
    chalk.red(`automation table initialization failed: ${error.message}`),
  );
});
await initialize_user_tables().catch((error) => {
  console.error(
    chalk.red(`user table initialization failed: ${error.message}`),
  );
});
await initialize_logistic_map_span_catalog().catch((error) => {
  console.error(
    chalk.red(
      `logistic-map span catalog initialization failed: ${error.message}`,
    ),
  );
});
await initialize_logistic_map_span_review_sample().catch((error) => {
  console.error(
    chalk.red(
      `logistic-map review-sample initialization failed: ${error.message}`,
    ),
  );
});

app.listen(FRACTO_DATA_PORT, () => {
  console.log(
    chalk.green(
      `fracto-data-server is running on http://localhost:${FRACTO_DATA_PORT}`,
    ),
  );
});

app.get("/", handle_main_status);
app.get("/healthz", handle_health);
app.use((req, res, next) => {
  if (
    req.path === "/" ||
    req.path === "/healthz" ||
    (req.method === "GET" &&
      req.path === "/assets" &&
      Object.keys(req.query).length === 3 &&
      req.query.asset_type === "image" &&
      req.query.width === "4800" &&
      req.query.height === "4800") ||
    req.path.startsWith("/user/session/") ||
    ["/login_event", "/user/bootstrap", "/user/upsert"].includes(req.path) ||
    req.path === "/ensure_table"
  )
    return next();
  return require_enabled_user_if_configured(req, res, next);
});
app.get("/logs", handle_logs);

app.get("/fracto_calc", handle_fracto_calc);

app.get("/utils/farey_sequence", handle_farey_sequence);
app.get("/radian_data", handle_radian_data);
app.put("/radial_point", handle_put_radial_point);

app.get("/wordnet_mappings", handle_wordnet_mappings);
app.post("/data/request", require_data_editor, handle_data_request);
app.put(
  "/wordnet_mappings/:cardinality/notes",
  require_world_notes_origin,
  handle_world_notes,
);

app.get("/minibrots", handle_minibrots);
app.use("/orbital-data", create_orbital_data_router());
app.get("/minibrot/:id/terrain-region", handle_minibrot_terrain_region);
app.put("/minibrot", handle_minibrot);
app.get("/minibrot/:id/ray-paths", handle_minibrot_rays_get);
app.put("/minibrot/:id/ray-paths", handle_minibrot_rays_put);

app.get("/asset", handle_asset);
app.get("/assets", handle_assets);
app.post("/video", handle_video);
app.get("/video/:id", handle_video_get);
app.put("/video/:id", handle_video_update);

app.get("/tiles", handle_tiles);
app.get("/tile_coverage", handle_tile_coverage);
app.get("/tile", handle_tile_get);
app.put("/tile", handle_tile);
app.post("/backup", require_administrator, handle_backup);
app.get(
  "/query",
  (req, res, next) =>
    req.query.table === "users"
      ? require_administrator(req, res, next)
      : next(),
  handle_query,
);
app.get("/user/session/:id", handle_session_user);
app.get("/users", require_administrator, handle_users);
app.get("/login_events", require_administrator, handle_login_events);
app.post("/login_event", handle_login_event);
app.post("/user/bootstrap", create_user_bootstrap_route());
app.post("/user/upsert", create_user_upsert_route());
app.put("/user/:id", require_administrator, handle_user_update);
app.post(
  "/ensure_table",
  (req, res, next) => {
    if (
      ["users", "login_events"].includes(
        `${req.body?.table || ""}`.toLowerCase(),
      )
    ) {
      return require_administrator(req, res, next);
    }
    if (process.env.FRACTO_AUTH_REQUIRED === "true") {
      return require_internal_service(req, res, next);
    }
    return next();
  },
  handle_ensure_table,
);
app.get("/automation", handle_automation);
app.post("/automation", handle_automation_create);
app.post("/automation/claim", handle_claim_automation);
app.put("/automation/:id", handle_automation_update);

app.get("/solve", handle_solve);
app.get("/orbital", handle_orbital);
app.get("/orbitals", handle_orbitals);
app.get("/orbitals/seed-survey", handle_seed_survey_start);
app.get("/orbitals/seed-survey/:job_id", handle_seed_survey_job);
app.get("/circuitry", handle_circuitry);
app.get("/orbital_discovery", handle_orbital_discovery);
app.get("/orbital_spectrum", handle_orbital_spectrum);
app.get("/orbital_pyramid", handle_orbital_pyramid);
app.get("/orbital_newton", handle_orbital_newton);
app.post("/logistic_map/level_one", handle_logistic_map_level_one_start);
app.get("/logistic_map/jobs/:job_id", handle_logistic_map_job_status);

app.get("/lore_categories", handle_lore_categories);
app.get("/lore_content", handle_lore_content);
app.put("/lore_storage", handle_lore_storage);
app.get("/lore_content_list", handle_lore_content_list);

app.get("/hyper_complex_buffer", handle_hyper_complex_buffer);
