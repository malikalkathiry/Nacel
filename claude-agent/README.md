# Plugin agen Claude untuk Nacel

Skill dan setelan untuk Claude Code yang berjalan di box (Haiku 5.5, effort high).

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

Server MCP `nacel` (meneruskan tool ke `/api/agent/tools/*` dengan run token) belum dibuat.

## Skill

`nacel-automation`, `nacel-design`, `nacel-operasional`, `nacel-medsos`, `nacel-pelanggan`. Format mengikuti dokumentasi skill Anthropic; isinya ditulis dari tool dan aksi Nacel sendiri.
