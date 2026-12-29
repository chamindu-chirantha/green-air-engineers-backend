import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import mongoose from 'mongoose';

// Provide test-only env values before importing app/env
process.env.NODE_ENV = 'test';
if (!process.env.JWT_SECRET) {
  process.env.JWT_SECRET = 'phase4-local-test-secret-key-32-chars-min';
}

import { app } from '../app.js';
import { Owner } from '../models/Owner.js';
import { hashPassword, verifyPassword } from '../utils/auth.js';

interface StoredOwner {
  _id: mongoose.Types.ObjectId;
  name: string;
  email: string;
  passwordHash: string;
}

async function runAuthTests(): Promise<void> {
  // Verify bcryptjs hashing never stores plain-text password
  const sampleHash = await hashPassword('StrongPass123!');
  assert.notEqual(sampleHash, 'StrongPass123!');
  assert.equal(await verifyPassword('StrongPass123!', sampleHash), true);
  assert.equal(await verifyPassword('WrongPass', sampleHash), false);
  assert.equal(await verifyPassword('AnyPass', null), false);

  // In-memory Owner store for isolated HTTP auth route testing without mutating Atlas
  const owners: StoredOwner[] = [];

  Owner.countDocuments = (() =>
    Promise.resolve(owners.length)) as typeof Owner.countDocuments;

  Owner.create = (async (doc: { name: string; email: string; passwordHash: string }) => {
    const created: StoredOwner = {
      _id: new mongoose.Types.ObjectId(),
      name: doc.name.trim(),
      email: doc.email.toLowerCase().trim(),
      passwordHash: doc.passwordHash,
    };
    owners.push(created);
    return created;
  }) as unknown as typeof Owner.create;

  Owner.findOne = ((query: { email?: string }) => ({
    select: async () =>
      owners.find((o) => o.email === query.email?.toLowerCase().trim()) ?? null,
  })) as unknown as typeof Owner.findOne;

  Owner.findByIdAndUpdate = ((id: string, update: { name: string }) => ({
    select: async () => {
      const owner = owners.find((item) => item._id.toString() === id);
      if (owner) owner.name = update.name;
      return owner ?? null;
    },
  })) as unknown as typeof Owner.findByIdAndUpdate;

  const server = app.listen(0);
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://localhost:${port}`;

  try {
    // 1. Status before first owner
    const statusBefore = await fetch(`${baseUrl}/api/auth/status`);
    assert.equal(statusBefore.status, 200);
    assert.deepEqual(await statusBefore.json(), { initialized: false });

    // 2. Unauthenticated access to protected route -> 401
    const unauthRes = await fetch(`${baseUrl}/api/business/ping`);
    assert.equal(unauthRes.status, 401);

    // 3. First-owner registration -> 201 (owner must then log in)
    const registerRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Green Air Owner',
        email: 'owner@greenairengineers.com',
        password: 'OwnerPassword123!',
      }),
    });
    assert.equal(registerRes.status, 201);
    const registerBody = (await registerRes.json()) as {
      owner: { id: string; name: string; email: string };
    };
    assert.equal(registerBody.owner.name, 'Green Air Owner');
    assert.equal(registerBody.owner.email, 'owner@greenairengineers.com');

    // 4. Status after first owner -> initialized: true
    const statusAfter = await fetch(`${baseUrl}/api/auth/status`);
    assert.deepEqual(await statusAfter.json(), { initialized: true });

    // 5. Duplicate email registration -> 409, different email -> 201
    const duplicateEmailRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Duplicate User',
        email: 'owner@greenairengineers.com',
        password: 'AnotherPassword123!',
      }),
    });
    assert.equal(duplicateEmailRes.status, 409);

    const secondUserRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Second User',
        email: 'second@greenairengineers.com',
        password: 'SecondPassword123!',
      }),
    });
    assert.equal(secondUserRes.status, 201);

    // 6. Invalid login (wrong password) -> 401 generic message
    const badPassRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'owner@greenairengineers.com',
        password: 'WrongPassword!',
      }),
    });
    assert.equal(badPassRes.status, 401);
    const badPassBody = (await badPassRes.json()) as { error: string };
    assert.equal(badPassBody.error, 'Invalid email or password.');

    // 7. Invalid login (unknown email) -> identical 401 generic message
    const unknownEmailRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'nobody@example.com',
        password: 'WrongPassword!',
      }),
    });
    assert.equal(unknownEmailRes.status, 401);
    const unknownEmailBody = (await unknownEmailRes.json()) as { error: string };
    assert.equal(unknownEmailBody.error, 'Invalid email or password.');

    // 8. Valid login -> 200 + cookie
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'owner@greenairengineers.com',
        password: 'OwnerPassword123!',
      }),
    });
    assert.equal(loginRes.status, 200);
    const loginCookieHeader = loginRes.headers.get('set-cookie');
    assert.ok(loginCookieHeader && loginCookieHeader.includes('ac_care_token='));
    const sessionCookie = loginCookieHeader.split(';')[0];

    // 9. Authenticated access to protected route -> 200
    const authedPingRes = await fetch(`${baseUrl}/api/business/ping`, {
      headers: { Cookie: sessionCookie },
    });
    assert.equal(authedPingRes.status, 200);
    const pingBody = (await authedPingRes.json()) as {
      ok: boolean;
      owner: { email: string };
    };
    assert.equal(pingBody.ok, true);
    assert.equal(pingBody.owner.email, 'owner@greenairengineers.com');

    // 10. Authenticated profile-name update persists and refreshes the session
    const updateProfileRes = await fetch(`${baseUrl}/api/auth/profile`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: sessionCookie,
      },
      body: JSON.stringify({ name: 'Updated Owner Name' }),
    });
    assert.equal(updateProfileRes.status, 200);
    const updateProfileBody = (await updateProfileRes.json()) as {
      owner: { name: string; email: string };
    };
    assert.equal(updateProfileBody.owner.name, 'Updated Owner Name');
    assert.equal(updateProfileBody.owner.email, 'owner@greenairengineers.com');
    const updatedCookie = updateProfileRes.headers.get('set-cookie');
    assert.ok(updatedCookie && updatedCookie.includes('ac_care_token='));
    const refreshedMeRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: updatedCookie.split(';')[0] },
    });
    const refreshedMeBody = (await refreshedMeRes.json()) as {
      owner: { name: string };
    };
    assert.equal(refreshedMeBody.owner.name, 'Updated Owner Name');

    const invalidProfileRes = await fetch(`${baseUrl}/api/auth/profile`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: updatedCookie.split(';')[0],
      },
      body: JSON.stringify({ name: 'x' }),
    });
    assert.equal(invalidProfileRes.status, 400);

    // 11. Logout -> 200
    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: updatedCookie.split(';')[0] },
    });
    assert.equal(logoutRes.status, 200);

    console.log('All Phase 4 owner authentication tests passed.');
  } finally {
    server.close();
  }
}

runAuthTests().catch((error) => {
  console.error('Auth tests failed:', error);
  process.exit(1);
});
