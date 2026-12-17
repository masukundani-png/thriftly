# Emakethe: second-hand marketplace for Eswatini

A marketplace where anyone can open a shop, list second-hand items at a fixed price or by auction, take offers, and collect orders with a PIN at a pick-up point. Prices are in Emalangeni (E); the interface switches between English and siSwati and installs as a phone app.

**Live demo:** https://masukundani-png.github.io/thriftly/ (read-only static demo with sample listings)
**Portfolio:** https://masukundani-png.github.io/projects.html

## What's here

| Path | What it is |
|---|---|
| [`thriftly/`](thriftly/) | The app: a Node.js server using SQLite, no npm dependencies. See [`thriftly/README.md`](thriftly/README.md) for features, demo accounts and sign-in / MTN MoMo setup |
| [`docs/`](docs/) | The static demo that is published to GitHub Pages, plus [`deployment.md`](docs/deployment.md) |
| [`render.yaml`](render.yaml) | Render deployment: one web service with a persistent disk for the database and photos |

## Run locally

```bash
cd thriftly
node server.js     # Node 22.5+, then open http://localhost:3000
node seed.js       # optional demo data
```

Deployment steps and the one-instance, persistent-disk requirement are in [`docs/deployment.md`](docs/deployment.md).
