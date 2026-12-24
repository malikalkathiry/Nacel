import importlib.util
import json
import os
import pathlib
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer

PLUGIN = pathlib.Path(__file__).resolve().parents[1] / "plugins" / "nacel-tools" / "__init__.py"
spec = importlib.util.spec_from_file_location("nacel_tools", PLUGIN)
plugin = importlib.util.module_from_spec(spec)
spec.loader.exec_module(plugin)

TOKEN = "api-" + "a" * 40
seen = []


class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        seen.append({"path": self.path, "auth": self.headers.get("Authorization"),
                     "key": self.headers.get("X-Nacel-Tool-Key"), "body": json.loads(self.rfile.read(length))})
        status, body = (401, {"ok": False, "error": "Token jalankan tidak berlaku."}) if self.headers.get("Authorization") == "Bearer api-" + "b" * 40 \
            else (200, {"ok": True, "data": {"x": 1}})
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps(body).encode())

    def log_message(self, *args):
        pass


class Ctx:
    def __init__(self):
        self.tools = {}

    def register_tool(self, name, toolset, schema, handler):
        self.tools[name] = (toolset, schema, handler)


class NacelToolsTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = HTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        os.environ["NACEL_WEB_URL"] = f"http://127.0.0.1:{cls.server.server_port}"
        os.environ["NACEL_TOOL_KEY"] = "kunci-uji"
        cls.ctx = Ctx()
        plugin.register(cls.ctx)

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def setUp(self):
        seen.clear()

    def call(self, name, params, **kwargs):
        return json.loads(self.ctx.tools[name][2](params, **kwargs))

    def test_registers_only_read_tools_and_submit_proposal(self):
        self.assertEqual(sorted(self.ctx.tools), sorted(
            ["get_agent_context", "get_business_summary", "list_products", "get_stock", "list_suppliers", "list_purchase_orders", "list_posters", "get_design_guide", "list_contacts", "get_contact", "list_leads", "get_lead", "list_deals", "get_deal", "list_crm_tasks", "list_conversations", "get_conversation", "get_timeline", "list_staff", "list_shift_types", "list_shifts", "list_sales_orders", "get_sales_order", "list_sales_imports", "list_contact_identities", "list_cash_accounts", "list_cash_transactions", "list_cash_categories", "list_cash_reconciliations", "list_connections", "list_emails", "list_social_channels", "list_social_posts", "get_social_post", "get_social_engagement", "studio_get_design", "studio_list_assets", "studio_create_design", "studio_apply_ops", "studio_render", "studio_delete_design", "marketplace_sync_status", "submit_proposal"]))
        submit_desc = self.ctx.tools["submit_proposal"][1]["description"]
        self.assertNotIn("cash_import.create", submit_desc)
        self.assertNotIn("sales_import.create", submit_desc)
        self.assertIn("gmail.send", submit_desc)
        self.assertIn("whatsapp.send", submit_desc)
        self.assertIn("catalog.import_products", submit_desc)
        self.assertIn("social_post.schedule", submit_desc)
        self.assertIn("social_post.publish", submit_desc)
        self.assertIn("social_post.cancel", submit_desc)
        self.assertIn("social_post.unpublish", submit_desc)
        self.assertIn("social_channel.remove", submit_desc)
        self.assertIn("contactId (+ channelId?", submit_desc)
        self.assertIn("buyerHandleKind?", submit_desc)
        self.assertIn("datang_langsung", submit_desc)
        self.assertIn("channels", self.ctx.tools["get_contact"][1]["description"])
        self.assertIn("crm_task.create", submit_desc)
        self.assertIn("crm_message.log", submit_desc)
        self.assertNotIn("crm_message.receive", submit_desc)
        self.assertIn("pihak luar", self.ctx.tools["get_conversation"][1]["description"])
        engagement = self.ctx.tools["get_social_engagement"][1]
        self.assertIn("bukan nol", engagement["description"])
        self.assertEqual(engagement["parameters"]["properties"]["days"]["maximum"], 30)
        for name, (toolset, schema, _) in self.ctx.tools.items():
            self.assertEqual(toolset, "nacel")
            self.assertNotIn("workspaceId", json.dumps(schema["parameters"]), name)
            self.assertNotIn("workspace_id", json.dumps(schema["parameters"]), name)

    def test_business_summary_and_date_filters_match_the_tool_api(self):
        _, summary, _ = self.ctx.tools["get_business_summary"]
        self.assertEqual(set(summary["parameters"]["properties"]), {"from", "to", "days"})
        self.assertNotIn("required", summary["parameters"])
        self.assertEqual(summary["parameters"]["properties"]["days"]["maximum"], 366)
        self.assertIn("jangan menjumlahkan daftar", summary["description"])
        for name in ("list_sales_orders", "list_cash_transactions"):
            properties = self.ctx.tools[name][1]["parameters"]["properties"]
            self.assertEqual(properties["from"]["type"], "string", name)
            self.assertEqual(properties["to"]["type"], "string", name)
            self.assertIn("get_business_summary", self.ctx.tools[name][1]["description"], name)
        self.assertIn("today", self.ctx.tools["get_agent_context"][1]["description"])

    def test_forwards_summary_and_filter_params_unchanged(self):
        self.call("get_business_summary", {"from": "2026-12-01", "to": "2026-12-23"}, session_id=TOKEN)
        self.call("list_sales_orders", {"from": "2026-12-20", "limit": 5}, session_id=TOKEN)
        self.assertEqual([(entry["path"], entry["body"]) for entry in seen], [
            ("/api/agent/tools/get_business_summary", {"from": "2026-12-01", "to": "2026-12-23"}),
            ("/api/agent/tools/list_sales_orders", {"from": "2026-12-20", "limit": 5}),
        ])

    def test_studio_apply_ops_uses_exported_schema_and_examples(self):
        schema_path = PLUGIN.parent / "studio_ops_schema.json"
        exported = json.loads(schema_path.read_text(encoding="utf-8"))
        _, schema, _ = self.ctx.tools["studio_apply_ops"]
        ops_schema = schema["parameters"]["properties"]["ops"]
        self.assertEqual(ops_schema, exported)
        self.assertLess(len(json.dumps(ops_schema, separators=(",", ":")).encode("utf-8")), 8192)
        ops = {variant["properties"]["op"]["const"] for variant in ops_schema["items"]["oneOf"]}
        self.assertEqual(ops, {
            "set_canvas", "set_background", "add_layer", "update_layer",
            "move_layer", "delete_layer", "reorder_layer", "replace_scene",
        })
        add_layer_variant = next(
            variant for variant in ops_schema["items"]["oneOf"]
            if variant["properties"]["op"]["const"] == "add_layer"
        )
        layer_types = {variant["properties"]["type"]["const"] for variant in add_layer_variant["properties"]["layer"]["oneOf"]}
        self.assertEqual(layer_types, {"text", "image", "shape"})
        self.assertIn("Contoh 1", schema["description"])
        self.assertIn("Contoh 2", schema["description"])
        self.assertIn("DISKON 50%", schema["description"])
        self.assertIn("jangan studio_create_design", schema["description"])
        self.assertIn("shape dan text", schema["description"])
        _, create_schema, _ = self.ctx.tools["studio_create_design"]
        self.assertIn("posterId", create_schema["description"])
        self.assertEqual(create_schema["parameters"]["properties"]["ops"], exported)
        self.assertEqual(create_schema["parameters"]["properties"]["autoRender"], {"type": "boolean"})
        self.assertEqual(schema["parameters"]["properties"]["autoRender"], {"type": "boolean"})
        for description in (schema["description"], create_schema["description"]):
            self.assertIn("productId", description)

    def test_forwards_with_session_token_and_tool_key(self):
        result = self.call("list_products", {"search": "kain"}, session_id=TOKEN)
        self.assertTrue(result["success"])
        self.assertEqual(seen[0], {"path": "/api/agent/tools/list_products", "auth": f"Bearer {TOKEN}",
                                   "key": "kunci-uji", "body": {"search": "kain"}})

    def test_refuses_without_valid_session(self):
        for kwargs in ({}, {"session_id": "api-pendek"}, {"session_id": None}, {"session_id": "x" * 44}):
            result = self.call("get_agent_context", {}, **kwargs)
            self.assertFalse(result["success"])
        self.assertEqual(seen, [])

    def test_task_id_fallback_must_match_token_shape(self):
        self.assertTrue(self.call("get_agent_context", {}, task_id=TOKEN)["success"])
        self.assertFalse(self.call("get_agent_context", {}, task_id="bukan-token")["success"])

    def test_surfaces_server_rejection_without_leaking_credentials(self):
        result = self.call("get_agent_context", {}, session_id="api-" + "b" * 40)
        self.assertFalse(result["success"])
        self.assertNotIn("kunci-uji", json.dumps(result))

    def test_unreachable_server_fails_closed(self):
        os.environ["NACEL_WEB_URL"] = "http://127.0.0.1:1"
        try:
            result = self.call("get_agent_context", {}, session_id=TOKEN)
        finally:
            os.environ["NACEL_WEB_URL"] = f"http://127.0.0.1:{self.server.server_port}"
        self.assertFalse(result["success"])
        self.assertNotIn("kunci-uji", json.dumps(result))

    def test_missing_env_fails_closed(self):
        saved = os.environ.pop("NACEL_TOOL_KEY")
        try:
            self.assertFalse(self.call("get_agent_context", {}, session_id=TOKEN)["success"])
        finally:
            os.environ["NACEL_TOOL_KEY"] = saved


if __name__ == "__main__":
    unittest.main()
