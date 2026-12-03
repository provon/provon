import { hashPassword } from '@provon/auth/credentials/password';
import { createAuthUserId } from '@provon/auth/users/user-store';
import { createMetaDb, metaSchema } from '@provon/meta-store/db/meta-db';
import { createClientForTarget, getSeedDatabaseTargets, loadEnvLocal } from './env.js';

function getArg(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  if (index === -1 || index + 1 >= args.length) return undefined;
  return args[index + 1];
}

async function main(): Promise<void> {
  loadEnvLocal();

  const args = process.argv.slice(2);
  const email = getArg(args, '--email') ?? 'user@provon.dev';
  const name = getArg(args, '--name') ?? 'Provon User';
  const password = getArg(args, '--password') ?? 'provon123';
  const unverified = args.includes('--unverified');

  const databases = getSeedDatabaseTargets();
  const client = createClientForTarget(databases.meta);
  try {
    const db = createMetaDb(client);
    const now = Date.now();
    const userId = createAuthUserId();

    await db.insert(metaSchema.users).values({
      id: userId,
      email,
      name,
      emailVerified: unverified ? null : now,
      sessionValidAfter: 0,
      image: null,
      createdAt: now,
      updatedAt: now,
    });

    const credential = await hashPassword(password);
    await db.insert(metaSchema.authPasswordCredentials).values({
      userId,
      passwordHash: credential.passwordHash,
      passwordSalt: credential.passwordSalt,
      passwordIterations: credential.passwordIterations,
      createdAt: now,
      updatedAt: now,
    });

    console.log('Created demo user:');
    console.log(`  userId:   ${userId}`);
    console.log(`  email:    ${email}`);
    console.log(`  name:     ${name}`);
    console.log(`  verified: ${!unverified}`);
    console.log(`  password: ${password}`);
  } finally {
    await client.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
