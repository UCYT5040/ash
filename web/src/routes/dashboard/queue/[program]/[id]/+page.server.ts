import { eq } from 'drizzle-orm';
import type { PageServerLoad } from './$types';
import { CoordinatorService } from '#lib/server/coordinator';
import { getDb } from '#lib/server/db';
import { programNames } from '#lib/server/db/schema';
import { requireAuthenticatedReviewer } from '#lib/server/guard';

export const load: PageServerLoad = async ({ locals, params, request }) => {
	await requireAuthenticatedReviewer(locals, request);
	const db = await getDb();
	const coordinator = new CoordinatorService(db);

	const snapshot = coordinator.getProjectSnapshot(params.program, params.id);
	const programRow = db
		.select({ name: programNames.name })
		.from(programNames)
		.where(eq(programNames.programId, params.program))
		.get();

	return {
		programSlug: params.program,
		programName: programRow?.name ?? params.program,
		projectId: params.id,
		ariUrl: `https://ari.hackclub.com/p/${encodeURIComponent(params.program)}/review/${encodeURIComponent(params.id)}`,
		snapshot
	};
};
