'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { gunzipSync } = require('node:zlib');
const forge = require('../VCPDistributedServer/Plugin/ProjectForge/ProjectForgeService');

async function fixture(t, { absent = false, undoCreation = false } = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'side-revert-record-'));
    const a = path.join(root, 'a'), b = path.join(root, 'b');
    fs.mkdirSync(a); fs.mkdirSync(b);
    const sentinel = path.join(b, 'untouched.txt');
    fs.writeFileSync(sentinel, 'other workspace\n');
    const dbPath = path.join(root, 'pf.db');
    const start = () => forge.initialize({ dbPath, config: { AST_INDEX_ENABLED: false },
        services: { workspaceService: { list: () => [
            { id: 'a', alias: 'a', path: a, enabled: true },
            { id: 'b', alias: 'b', path: b, enabled: true },
        ] } }, logger: { log() {}, warn() {} },
    });
    start();
    let db;
    t.after(async () => {
        db?.close();
        await forge.cleanup();
        const resolved = path.resolve(root);
        assert.equal(path.dirname(resolved), path.resolve(os.tmpdir()));
        assert.ok(path.basename(resolved).startsWith('side-revert-record-'));
        fs.rmSync(resolved, { recursive: true, force: true });
    });
    const projectId = (await forge.processToolCall({ command: 'CreateProject', workspace: 'a', name: 'record failure', dir: 'project' })).details.project.id;
    const created = await forge.processToolCall({ command: 'CreateFile', projectId, path: 'file.txt', content: 'v1\n', reason: 'initial' });
    const edit = await forge.processToolCall({ command: 'EditCode', projectId, path: 'file.txt', start: 1, end: 1, content: 'v2', reason: 'edit' });
    const nodeId = undoCreation ? created.details.nodeId : edit.details.nodeId;
    const file = path.join(a, 'project', 'file.txt');
    const original = Buffer.from('manual content\r\n\0binary bytes\n');
    if (absent) fs.unlinkSync(file);
    else fs.writeFileSync(file, original);
    const request = { projectId, nodeId, mode: 'before', signature: 'private user' };
    const plan = await forge.gui.revertFileChange({ ...request, dryRun: true });
    db = new DatabaseSync(dbPath);
    const attempt = () => forge.gui.revertFileChange({ ...request, force: true, expectedHash: plan.expectedHash });
    const restart = async () => { await forge.cleanup(); start(); await forge.gui.getProject(projectId); };
    const failRecord = () => db.exec("CREATE TRIGGER reject_history BEFORE INSERT ON nodes WHEN NEW.op='rollback' BEGIN SELECT RAISE(ABORT, 'history write failed'); END");
    const permitRecord = () => db.exec('DROP TRIGGER reject_history');
    const rollbackCount = () => db.prepare("SELECT count(*) AS n FROM nodes WHERE project_id=? AND op='rollback'").get(projectId).n;
    const journal = () => db.prepare(`
        SELECT p.operation_id, p.state, c.state AS change_state, b.data AS before_image
          FROM file_commit_plans p JOIN file_commit_changes c USING(operation_id)
          LEFT JOIN blobs b ON b.hash=c.before_hash
         WHERE p.project_id=? AND c.op='rollback'`).all(projectId);
    const read = () => fs.existsSync(file) ? fs.readFileSync(file) : null;
    const assertOtherWorkspace = () => assert.equal(fs.readFileSync(sentinel, 'utf8'), 'other workspace\n');
    return { file, db, attempt, restart, failRecord, permitRecord, rollbackCount, journal, read, assertOtherWorkspace };
}

for (const [label, options] of [
    ['existing file', {}], ['previously absent file', { absent: true }], ['removed file', { undoCreation: true }],
]) {
    test(`a side revert resumes exactly once after a failed SQLite history write (${label})`, async t => {
        const f = await fixture(t, options), before = f.read();
        const target = options.undoCreation ? null : Buffer.from('v1\n');
        f.failRecord();
        await assert.rejects(f.attempt(), /history write failed/);
        assert.deepEqual(f.read(), target);
        assert.equal(f.rollbackCount(), 0);
        const [pending] = f.journal();
        assert.equal(pending.state, 'prepared');
        assert.equal(pending.change_state, 'applied');
        assert.deepEqual(pending.before_image === null ? null : gunzipSync(pending.before_image), before);
        f.permitRecord();
        for (let start = 0; start < 2; start++) {
            await f.restart();
            assert.equal(f.rollbackCount(), 1);
            const rows = f.journal();
            assert.equal(rows.length, 1);
            assert.equal(rows[0].operation_id, pending.operation_id);
            assert.equal(rows[0].state, 'committed');
            assert.deepEqual(rows[0].before_image === null ? null : gunzipSync(rows[0].before_image), before);
            assert.deepEqual(f.read(), target);
            f.assertOtherWorkspace();
        }
    });
}

test('failure to write the recovery journal prevents the file change', async t => {
    const f = await fixture(t), before = f.read();
    f.db.exec("CREATE TRIGGER reject_plan BEFORE INSERT ON file_commit_plans BEGIN SELECT RAISE(ABORT, 'journal unavailable'); END");
    await assert.rejects(f.attempt(), /journal unavailable/);
    assert.deepEqual(f.read(), before);
    assert.deepEqual(f.journal(), []);
    assert.equal(f.rollbackCount(), 0);
    f.assertOtherWorkspace();
});

test('denied atomic replacement preserves the file and permits a later retry', async t => {
    const f = await fixture(t), before = f.read();
    const dir = path.dirname(f.file), mode = fs.statSync(dir).mode & 0o777;
    fs.chmodSync(dir, 0o555);
    try {
        await assert.rejects(f.attempt(), /permission denied|operation not permitted|EACCES|EPERM/i);
        assert.deepEqual(f.read(), before);
        assert.equal(f.rollbackCount(), 0);
    } finally {
        fs.chmodSync(dir, mode);
    }
    assert.equal((await f.attempt()).status, 'ok');
    assert.deepEqual(f.read(), Buffer.from('v1\n'));
    assert.equal(f.rollbackCount(), 1);
    f.assertOtherWorkspace();
});

test('recovery preserves a newer external edit and keeps the exact original bytes', async t => {
    const f = await fixture(t), before = f.read();
    f.failRecord();
    await assert.rejects(f.attempt(), /history write failed/);
    f.permitRecord();
    const external = Buffer.from('new external content\r\n');
    fs.writeFileSync(f.file, external);
    await assert.rejects(f.restart());
    assert.deepEqual(f.read(), external);
    const [row] = f.journal();
    assert.equal(row.state, 'conflict');
    assert.deepEqual(gunzipSync(row.before_image), before);
    assert.equal(f.rollbackCount(), 0);
    await f.restart();
    assert.deepEqual(f.read(), external);
    assert.equal(f.rollbackCount(), 0);
    f.assertOtherWorkspace();
});
