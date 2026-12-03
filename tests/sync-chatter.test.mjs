/**
 * Network budget for the 100 ms sync loop (SimApp.syncTick) on the Cloudflare backend.
 *
 * Every message a pair room saves is a billed storage write. In Dec 2026 a loop that re-sent
 * lobby flags every tick made each pair save ~10 times a second and used up the free plan's
 * daily rows-written limit in a single class. These tests run the real loop against the real
 * room rules and fail if an idle client sends anything, or if the server saves anything.
 *
 * Run: npm run test:chatter
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createSyncedPair } from "./helpers/simapp-harness.mjs";

const settle = () => new Promise((r) => setTimeout(r, 0));

/** A synced Cloudflare pair whose server counts every message it receives and every save. */
async function meteredPair() {
    const pair = await createSyncedPair({ hostRole: "patient", clientRole: "observer", backend: "cf" });
    await settle();
    const core = pair.room.core;
    const meter = { messages: [], saves: 0 };
    const handle = core.handle.bind(core);
    core.handle = (conn, msg, tokens) => {
        const res = handle(conn, msg, tokens);
        meter.messages.push(msg && msg.t);
        if (res.dirty) meter.saves += 1;
        return res;
    };
    meter.reset = () => {
        meter.messages = [];
        meter.saves = 0;
    };
    return { ...pair, meter };
}

/** Runs `n` loop passes on both devices (n = 10 is one second of real time). */
async function idle(pair, n) {
    for (let i = 0; i < n; i++) {
        await pair.host.run(() => pair.host.sim.syncTick());
        await pair.client.run(() => pair.client.sim.syncTick());
        await settle();
    }
}

describe("sync loop network budget (Cloudflare)", () => {
    it("ten idle seconds mid-simulation send nothing and save nothing", async () => {
        const pair = await meteredPair();
        await idle(pair, 3); // let any first-pass catch-up finish
        pair.meter.reset();
        await idle(pair, 100);
        assert.deepEqual(pair.meter.messages, [], "idle loop sent messages to the server");
        assert.equal(pair.meter.saves, 0);
    });

    it("lobby flags are sent once when missing, then never again", async () => {
        const pair = await meteredPair();
        await pair.host.run(() => {
            pair.host.sim.setVal("lobby_observer", false, true);
        });
        await settle();
        pair.meter.reset();
        await idle(pair, 50);
        assert.equal(pair.host.playroom.getState("lobby_observer"), true, "host restores the flag");
        assert.equal(pair.meter.saves, 1, `expected one save, got ${pair.meter.saves}`);
        assert.ok(pair.meter.messages.length <= 1, `expected one message, got ${pair.meter.messages.length}`);
    });

    it("a partner who drops out doesn't make the remaining device chatter", async () => {
        const pair = await meteredPair();
        await idle(pair, 3);
        pair.client.playroom.disconnect();
        await settle();
        pair.meter.reset();
        for (let i = 0; i < 100; i++) {
            await pair.host.run(() => pair.host.sim.syncTick());
            await settle();
        }
        assert.equal(pair.meter.saves, 0);
        assert.deepEqual(pair.meter.messages, []);
    });
});
