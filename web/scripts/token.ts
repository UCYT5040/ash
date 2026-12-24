import { Database } from 'bun:sqlite';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import { issueReviewerToken, revokeReviewerToken } from '../src/lib/server/auth';
import { ensureSchema } from '../src/lib/server/db/init';
import * as schema from '../src/lib/server/db/schema';

const [command, arg1, arg2] = process.argv.slice(2);
const rawUrl = process.env.DATABASE_URL?.trim() || 'local.db';
const sqlitePath = rawUrl.startsWith('file:') ? rawUrl.slice('file:'.length) : rawUrl;

const sqlite = new Database(sqlitePath);
ensureSchema(sqlite);
const db = drizzle(sqlite, { schema });

try {
	if (command === 'create') {
		if (!arg1?.trim()) {
			console.error('Usage: bun scripts/token.ts create <reviewerId> [label]');
			process.exit(2);
		}
		const issued = issueReviewerToken(db, arg1, arg2);
		console.log(JSON.stringify(issued, null, 2));
	} else if (command === 'revoke') {
		if (!arg1?.trim()) {
			console.error('Usage: bun scripts/token.ts revoke <tokenId>');
			process.exit(2);
		}
		const revoked = revokeReviewerToken(db, arg1);
		if (!revoked) {
			console.error(`Active token "${arg1}" not found.`);
			process.exit(1);
		}
		console.log(JSON.stringify({ ok: true, tokenId: arg1 }));
	} else {
		console.error('Usage: bun scripts/token.ts <create|revoke> ...');
		process.exit(2);
	}
} finally {
	sqlite.close();
}
