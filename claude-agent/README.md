# Plugin agen Claude untuk Nacel

Skill dan setelan untuk Claude Code yang berjalan di box (Sonnet 5.5, effort medium).

## Perintah peluncuran

```bash
claude -p "<prompt>" \
  --plugin-dir ~/nacel/claude-agent \
  --settings ~/nacel/claude-agent/settings.json \
  --tools Skill \
  --strict-mcp-config --mcp-config <berkas-mcp-nacel.json> \
  --output-format stream-json --verbose
```

`--tools Skill` dan `--strict-mcp-config` wajib. Tanpa keduanya, login langganan ikut membawa semua konektor claude.ai milik pemilik (Gmail, Drive, Neon, Railway, Microsoft 365, instabox) dan alat bawaan seperti Cron dan RemoteTrigger. Setelan saja tidak cukup: `settings.json` mematikan konektor claude.ai lewat `ENABLE_CLAUDEAI_MCP_SERVERS`, tetapi server MCP `instabox` (bisa menjalankan perintah di mesin) dan server plugin tetap terbawa tanpa `--strict-mcp-config`.

Server MCP `nacel` ada di `worker/nacel-mcp.ts` (stdio, protokol MCP). Daftar tool-nya `tools.json`, dibangkitkan dari plugin Hermes `hermes/plugins/nacel-tools`; tes `hermes/tests/test_claude_tools_manifest.py` memastikan keduanya sama. Perubahan tool dilakukan di plugin Hermes, lalu bangkitkan ulang manifes.

## Backend worker

Worker memakai Claude Code lewat `worker/claude-code.ts` secara bawaan. Untuk kembali ke Hermes, set `AGENT_BACKEND=hermes` di `nacel.env` dan restart `nacel-worker`. Butuh `NACEL_WEB_URL`, `NACEL_TOOL_KEY`, dan Claude Code yang sudah login di box (`claude auth status`). Batas pemakaian langganan dipakai bersama: saat habis, run gagal dengan kode `penyedia_penuh` dan sirkuit terbuka 90 detik.

## Skill

`nacel-automation`, `nacel-design`, `nacel-operasional`, `nacel-medsos`, `nacel-pelanggan`. Format mengikuti dokumentasi skill Anthropic; isinya ditulis dari tool dan aksi Nacel sendiri.
