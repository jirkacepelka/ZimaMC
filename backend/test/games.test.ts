import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { addonSpec } from "../src/addons.js";
import { dockerSpec, gameOf, metaFor, writePumpkinConfig } from "../src/games.js";
import { containerMemoryMB } from "../src/resources.js";
import type { ServerConfig } from "../src/store.js";

function sampleServer(overrides: Partial<ServerConfig>): ServerConfig {
  return {
    id: "test1234",
    name: "My Server",
    type: "PAPER",
    version: "1.21.8",
    memoryMB: 2048,
    cpus: 2,
    port: 25565,
    properties: {
      motd: "Welcome",
      maxPlayers: 10,
      difficulty: "normal",
      gamemode: "survival",
      pvp: true,
      onlineMode: true,
      whitelist: false,
      viewDistance: 10,
    },
    advanced: {},
    autoStart: true,
    projects: [],
    backup: { everyHours: 24, keep: 7, mode: "incremental" },
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

describe("multi-game & Rust Minecraft (Pumpkin)", () => {
  it("gives Pumpkin Rust ultra-low memory overhead and native support", () => {
    const meta = metaFor("PUMPKIN");
    expect(meta.id).toBe("minecraft");
    expect(meta.supportsNative).toBe(true);
    expect(meta.minMemoryMB).toBe(256);
    expect(containerMemoryMB(512, "PUMPKIN")).toBe(640);
    expect(containerMemoryMB(2048, "PAPER")).toBe(2560);
  });

  it("generates Pumpkin configuration.toml and Docker spec", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zimamc-pumpkin-"));
    const s = sampleServer({ type: "PUMPKIN", version: "latest", memoryMB: 512, port: 25570 });
    await writePumpkinConfig(dir, s, 25570);
    const toml = fs.readFileSync(path.join(dir, "configuration.toml"), "utf8");
    expect(toml).toContain('server_address = "0.0.0.0:25570"');
    expect(toml).toContain("max_players = 10");
    expect(toml).toContain('default_difficulty = "Normal"');
    expect(toml).toContain('default_gamemode = "Survival"');

    const spec = dockerSpec(s);
    expect(spec.image).toContain("pumpkin");
    expect(spec.portBindings["25565/tcp"]).toEqual([{ HostPort: "25570" }]);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("builds Valheim Docker spec with UDP port span, SYS_NICE, crossplay and BepInEx", () => {
    const s = sampleServer({
      type: "VALHEIM",
      version: "latest",
      port: 2456,
      memoryMB: 3072,
      gameOptions: { worldName: "Midgard", password: "vikings", public: true, crossplay: true, bepinex: true },
    });
    expect(gameOf(s.type)).toBe("valheim");
    expect(metaFor("VALHEIM").portSpan).toBe(2);
    const spec = dockerSpec(s);
    expect(spec.image).toContain("valheim-server");
    expect(spec.capAdd).toContain("SYS_NICE");
    expect(spec.portBindings["2456/udp"]).toEqual([{ HostPort: "2456" }]);
    expect(spec.portBindings["2457/udp"]).toEqual([{ HostPort: "2457" }]);
    expect(spec.env.WORLD_NAME).toBe("Midgard");
    expect(spec.env.SERVER_PASS).toBe("vikings");
    expect(spec.env.SERVER_PUBLIC).toBe("true");
    expect(spec.env.BEPINEX).toBe("true");
    expect(spec.env.SERVER_ARGS).toContain("-crossplay");
  });

  it("builds Factorio, Palworld, and Terraria Docker specs", () => {
    const factorio = dockerSpec(sampleServer({ type: "FACTORIO", port: 34197, gameOptions: { saveName: "factory1" } }));
    expect(factorio.image).toContain("factorio");
    expect(factorio.portBindings["34197/udp"]).toEqual([{ HostPort: "34197" }]);
    expect(factorio.env.SAVE_NAME).toBe("factory1");

    const palworld = dockerSpec(sampleServer({ type: "PALWORLD", port: 8211, gameOptions: { password: "pals", community: true } }));
    expect(palworld.image).toContain("palworld");
    expect(palworld.portBindings["8211/udp"]).toEqual([{ HostPort: "8211" }]);
    expect(palworld.env.SERVER_PASSWORD).toBe("pals");
    expect(palworld.env.COMMUNITY).toBe("true");

    const terraria = dockerSpec(sampleServer({ type: "TERRARIA", port: 7777, gameOptions: { worldName: "terra", worldSize: 3 } }));
    expect(terraria.image).toContain("terraria");
    expect(terraria.portBindings["7777/tcp"]).toEqual([{ HostPort: "7777" }]);
    expect(terraria.env.AUTOCREATE).toBe("3");
  });

  it("marks Valheim, Palworld, and Terraria as native-ready and configures addon specs", () => {
    expect(metaFor("VALHEIM").supportsNative).toBe(true);
    expect(metaFor("PALWORLD").supportsNative).toBe(true);
    expect(metaFor("TERRARIA").supportsNative).toBe(true);
    expect(metaFor("FACTORIO").supportsNative).toBe(false);

    expect(addonSpec("PUMPKIN")?.extensions).toContain(".wasm");
    expect(addonSpec("VALHEIM")?.extensions).toContain(".dll");
    expect(addonSpec("TERRARIA")?.extensions).toContain(".dll");
    expect(addonSpec("FACTORIO")?.extensions).toContain(".zip");
    expect(addonSpec("VANILLA")).toBeNull();
  });
});
