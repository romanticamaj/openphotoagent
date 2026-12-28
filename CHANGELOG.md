# Changelog

All notable changes to OpenPhotoAgent are documented here.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project follows [Semantic Versioning](https://semver.org/). See [VERSIONING.md](VERSIONING.md) for the full policy.

## [0.0.2](https://github.com/romanticamaj/openphotoagent/compare/v0.0.1...v0.0.2) (2026-12-28)


### ✨ Features

* **ask:** the conversation stays, follow-ups work, and answers say what they could not do ([#27](https://github.com/romanticamaj/openphotoagent/issues/27)) ([c3eb246](https://github.com/romanticamaj/openphotoagent/commit/c3eb2463d0a70fdb2d6b34770a970ad7ef8d3770))
* **ask:** 問 AI finds photos by where they were taken ([#33](https://github.com/romanticamaj/openphotoagent/issues/33)) ([7be3128](https://github.com/romanticamaj/openphotoagent/commit/7be31289ea017829f9bafd3b571ec7e38312e277))
* model downloads and organizing say what happens, and what to do about it ([#34](https://github.com/romanticamaj/openphotoagent/issues/34)) ([5592855](https://github.com/romanticamaj/openphotoagent/commit/5592855f25af307747f2c20fdf9fb3d4d32f38ba))
* OpenPhotoAgent desktop app — organize, find people, search, videos and MCP ([#17](https://github.com/romanticamaj/openphotoagent/issues/17)) ([68edf09](https://github.com/romanticamaj/openphotoagent/commit/68edf091d0edf333edfc47859ed9949f609b0e32))
* search results stay in place, and a selection can be copied by content ([#35](https://github.com/romanticamaj/openphotoagent/issues/35)) ([03cecf3](https://github.com/romanticamaj/openphotoagent/commit/03cecf3b7a2611d2b4dd3467babcbfc6f63fba55))
* **search:** find photos by where they were taken, and 「日本的照片」 no longer lists everything ([#30](https://github.com/romanticamaj/openphotoagent/issues/30)) ([829e6ed](https://github.com/romanticamaj/openphotoagent/commit/829e6ed3ebb80c7798d5e98286fa0fd87125f5d0))


### 🐛 Bug Fixes

* a first run without models says what to do, and paused plans are easy to find ([#25](https://github.com/romanticamaj/openphotoagent/issues/25)) ([9452cf6](https://github.com/romanticamaj/openphotoagent/commit/9452cf6d716709ba1682f1af781b6069bd5b0fbb))
* counts, states and motion say what really happens ([#36](https://github.com/romanticamaj/openphotoagent/issues/36)) ([ba3ddc5](https://github.com/romanticamaj/openphotoagent/commit/ba3ddc5cf07f5746a7359683641c7a9951da532b))
* **duplicates:** a clean-up never moves the last copy of a photo, and you choose which one stays ([#26](https://github.com/romanticamaj/openphotoagent/issues/26)) ([dde3310](https://github.com/romanticamaj/openphotoagent/commit/dde331070625599a80c541adece556b4c7b22ad9))
* **organize:** plans can be paused, survive a worker crash, and are easy to find again ([#24](https://github.com/romanticamaj/openphotoagent/issues/24)) ([9423ee6](https://github.com/romanticamaj/openphotoagent/commit/9423ee676cda76939d9a32798bc8604c26ed4dba))
* **organize:** the confidence thresholds set in 整理 decide that plan ([#23](https://github.com/romanticamaj/openphotoagent/issues/23)) ([5cced5d](https://github.com/romanticamaj/openphotoagent/commit/5cced5d51eeaabfb4de1fbecb637e43f56a7de41))
* **review:** choose any category and take an answer back ([#37](https://github.com/romanticamaj/openphotoagent/issues/37)) ([e207587](https://github.com/romanticamaj/openphotoagent/commit/e20758768dbbfec269c630db5e7ab1440790b0d7))
* **web:** plan progress, steadier search, and a search box that keeps its focus ([#21](https://github.com/romanticamaj/openphotoagent/issues/21)) ([f9ba6a1](https://github.com/romanticamaj/openphotoagent/commit/f9ba6a1221a9b6fb3e7ef2523ef5f8fe1c39297b))
* **web:** play is not lost when it is pressed before the first answer ([#32](https://github.com/romanticamaj/openphotoagent/issues/32)) ([ddb921b](https://github.com/romanticamaj/openphotoagent/commit/ddb921bce2e2d3eaef1d57584326ff229a98cac4))
* **web:** the light theme is really tested, and the memories button covers no heading ([#29](https://github.com/romanticamaj/openphotoagent/issues/29)) ([e28d352](https://github.com/romanticamaj/openphotoagent/commit/e28d3522b14a64bb5c2977dea49fc7ee51f4e1de))
* **web:** video copy says it is checking, cards do not cross, videos begin higher on a phone ([#22](https://github.com/romanticamaj/openphotoagent/issues/22)) ([7bcd5fa](https://github.com/romanticamaj/openphotoagent/commit/7bcd5fa1dec7e8e9fb66533c58835b4e4a01fd02))
* **worker:** a model download gives way to the analysis, and the nightly measures what it says ([#28](https://github.com/romanticamaj/openphotoagent/issues/28)) ([435abaf](https://github.com/romanticamaj/openphotoagent/commit/435abafb4278ab2210acf526183f50dba1dcdead))

## [0.0.1] - 2026-11-01

### 🎞 Design Preview

The first public snapshot of OpenPhotoAgent. **No runnable code yet.** This release publishes the complete design so the community can review it before the MVP (`v0.1.0`) is built.

### ✨ Highlights

- **Product definition:** an open-source, self-hosted photo AI that runs **Caption / Tagging / Classification** on your own GPU, organizes photos into folders safely and reversibly, offers hybrid AI search, and exposes everything to third-party agents through an **MCP server**.
- **16 GB GPU default stack:** SigLIP 2 for zero-shot classification and embeddings, plus Qwen3-VL-8B-Instruct FP8 as the main VLM, with Qwen3.6-35B-A3B as an optional reviewer for hard cases.
- **Privacy by design:** originals never leave the worker, four egress levels per workspace, and MCP agents can only *propose* file changes. A human approves them in the browser.

### 📚 Documentation

- `docs/00-master-plan.md`: positioning, requirement mapping, cross-spec decisions, roadmap
- `docs/01-prior-art-and-naming.md`: survey of about 30 related projects (Immich, PhotoPrism, TagGUI, Label Studio …), gap matrix, build-vs-fork decision, name availability
- `docs/02-system-architecture.md`: all-in-one and control plane + edge worker deployment, Postgres + pgvector with a `SKIP LOCKED` queue, data model, job lifecycle, REST and worker protocol, path sandbox, plan → approve → journal → execute file operations, monorepo layout
- `docs/03-inference-layer.md`: YAML model registry, `InferenceService` / adapter interfaces, task strategies (fused JSON, controlled-vocabulary tagging, cascade classification), VRAM management on Blackwell, built-in mini benchmark
- `docs/04-control-panel-ux.md`: user journeys, wireframes for 14 pages, "lightbox in a darkroom" design system, React 19 + Vite + shadcn/ui stack
- `docs/05-search-and-mcp.md`: hybrid search (image vectors + Traditional Chinese full-text + tags, fused with RRF), MCP server with 21 tools, OAuth 2.1 / PAT scopes, approval flow, prompt-injection threat model

### 🧰 Project

- README in English and Traditional Chinese, with light and dark banners
- Apache-2.0 license, `CONTRIBUTING.md`, `SECURITY.md`, issue templates (benchmark report, feature suggestion)
- Versioning policy (`VERSIONING.md`), this changelog, and release automation (release-please, plus a workflow that publishes a release on tag push)

### ⚠️ Known limitations

- All VRAM and throughput figures are **estimates** and will be measured in the M0 spike.
- The specs are written in Traditional Chinese. English translations are welcome.

[0.0.1]: https://github.com/romanticamaj/openphotoagent/releases/tag/v0.0.1
