import { getAccountData } from '$sol/api/solana.api';
import {
	ANCHOR_IDL_ACCOUNT_HEADER_LENGTH,
	ANCHOR_IDL_MAX_COMPRESSED_LENGTH,
	SOLANA_SIMULATION_TIMEOUT_MILLISECONDS
} from '$sol/constants/sol.constants';
import { loadSolProgramNames } from '$sol/services/sol-program-name.services';
import { solProgramNameStore } from '$sol/stores/sol-program-name.store';
import type { SolInstructionSummary } from '$sol/types/sol-instruction-summary';
import {
	decodeSolProgramIdlName,
	findSolProgramIdlAddress
} from '$sol/utils/sol-program-idl.utils';
import {
	mockSolAddress,
	mockSolAddress2,
	mockSolAddress3,
	mockSolAddress4
} from '$tests/mocks/sol.mock';
import { get } from 'svelte/store';

vi.mock('$sol/api/solana.api', () => ({
	getAccountData: vi.fn()
}));

vi.mock('$sol/utils/sol-program-idl.utils', () => ({
	findSolProgramIdlAddress: vi.fn(),
	decodeSolProgramIdlName: vi.fn()
}));

describe('sol-program-name.services', () => {
	describe('loadSolProgramNames', () => {
		const network = 'mainnet' as const;

		const route: SolInstructionSummary = { kind: 'route', program: mockSolAddress };
		const send: SolInstructionSummary = { kind: 'send', amount: 100n };

		beforeEach(() => {
			vi.clearAllMocks();

			solProgramNameStore.reset();

			vi.mocked(findSolProgramIdlAddress).mockResolvedValue(mockSolAddress2);
			vi.mocked(getAccountData).mockResolvedValue(new Uint8Array([1, 2, 3]));
			vi.mocked(decodeSolProgramIdlName).mockResolvedValue('jupiter');
		});

		it('should name the program a route ran through', async () => {
			await expect(loadSolProgramNames({ instructions: [route], network })).resolves.toStrictEqual([
				{ ...route, programName: 'jupiter' }
			]);

			expect(findSolProgramIdlAddress).toHaveBeenCalledExactlyOnceWith({
				programAddress: mockSolAddress
			});
			expect(getAccountData).toHaveBeenCalledExactlyOnceWith({
				address: mockSolAddress2,
				network,
				dataSlice: {
					offset: 0,
					length: ANCHOR_IDL_ACCOUNT_HEADER_LENGTH + ANCHOR_IDL_MAX_COMPRESSED_LENGTH
				}
			});
		});

		// An account opened inside an application's instruction names the program it is opened for.
		it('should name the programs of the lines under an instruction too', async () => {
			const opening: SolInstructionSummary = {
				kind: 'createAccount',
				program: mockSolAddress,
				rent: 41_899_840n
			};

			await expect(
				loadSolProgramNames({ instructions: [{ ...route, children: [opening] }], network })
			).resolves.toStrictEqual([
				{ ...route, programName: 'jupiter', children: [{ ...opening, programName: 'jupiter' }] }
			]);

			expect(findSolProgramIdlAddress).toHaveBeenCalledOnce();
		});

		it('should name the pool a leg of a route goes through', async () => {
			vi.mocked(decodeSolProgramIdlName).mockImplementation(({ length }) =>
				Promise.resolve(length === 3 ? 'jupiter' : 'fusionamm')
			);
			vi.mocked(getAccountData).mockImplementation(({ address }) =>
				Promise.resolve(new Uint8Array(address === mockSolAddress2 ? [1, 2, 3] : [1]))
			);
			vi.mocked(findSolProgramIdlAddress).mockImplementation(({ programAddress }) =>
				Promise.resolve(programAddress === mockSolAddress ? mockSolAddress2 : mockSolAddress3)
			);

			const leg: SolInstructionSummary = { ...send, via: mockSolAddress4 };

			await expect(
				loadSolProgramNames({ instructions: [{ ...route, children: [leg] }], network })
			).resolves.toStrictEqual([
				{ ...route, programName: 'jupiter', children: [{ ...leg, viaName: 'fusionamm' }] }
			]);
		});

		// The review names its instructions and the programs it cannot read in parallel, and the pool
		// of a routed swap is often among both.
		it('should read a program once when two lookups ask about it at the same time', async () => {
			const unread: SolInstructionSummary = { kind: 'unknown', program: mockSolAddress };

			await expect(
				Promise.all([
					loadSolProgramNames({ instructions: [route], network }),
					loadSolProgramNames({ instructions: [unread], network })
				])
			).resolves.toStrictEqual([
				[{ ...route, programName: 'jupiter' }],
				[{ ...unread, programName: 'jupiter' }]
			]);

			expect(getAccountData).toHaveBeenCalledOnce();
		});

		it('should leave an instruction that names no program untouched', async () => {
			await expect(loadSolProgramNames({ instructions: [send], network })).resolves.toStrictEqual([
				send
			]);

			expect(getAccountData).not.toHaveBeenCalled();
		});

		it('should ask about a program only once, even when it publishes nothing', async () => {
			vi.mocked(getAccountData).mockResolvedValue(undefined);

			await expect(loadSolProgramNames({ instructions: [route], network })).resolves.toStrictEqual([
				route
			]);
			await expect(loadSolProgramNames({ instructions: [route], network })).resolves.toStrictEqual([
				route
			]);

			expect(getAccountData).toHaveBeenCalledOnce();
		});

		it('should ask about a program only once across reviews', async () => {
			await loadSolProgramNames({ instructions: [route], network });

			await expect(loadSolProgramNames({ instructions: [route], network })).resolves.toStrictEqual([
				{ ...route, programName: 'jupiter' }
			]);

			expect(getAccountData).toHaveBeenCalledOnce();
		});

		it('should ask about the same program once when it appears twice in one review', async () => {
			await loadSolProgramNames({ instructions: [route, route], network });

			expect(getAccountData).toHaveBeenCalledOnce();
		});

		// A program that could not answer is not the same as one that has nothing to say.
		it('should leave a program unnamed and ask again when the read fails', async () => {
			vi.mocked(getAccountData).mockRejectedValueOnce(new Error('rate limited'));

			await expect(loadSolProgramNames({ instructions: [route], network })).resolves.toStrictEqual([
				route
			]);

			expect(console.warn).toHaveBeenCalledOnce();

			await expect(loadSolProgramNames({ instructions: [route], network })).resolves.toStrictEqual([
				{ ...route, programName: 'jupiter' }
			]);

			expect(getAccountData).toHaveBeenCalledTimes(2);
		});

		it('should not name a program whose account is not an IDL', async () => {
			vi.mocked(decodeSolProgramIdlName).mockResolvedValue(undefined);

			await expect(loadSolProgramNames({ instructions: [route], network })).resolves.toStrictEqual([
				route
			]);
		});

		// The same address is a different deployment on each cluster.
		it('should keep the names of one network out of another', async () => {
			await loadSolProgramNames({ instructions: [route], network });

			expect(get(solProgramNameStore).devnet).toBeUndefined();

			vi.mocked(decodeSolProgramIdlName).mockResolvedValue('something-else');

			await expect(
				loadSolProgramNames({ instructions: [route], network: 'devnet' })
			).resolves.toStrictEqual([{ ...route, programName: 'something-else' }]);
		});

		it('should do nothing when there are no instructions', async () => {
			await expect(loadSolProgramNames({ instructions: [], network })).resolves.toStrictEqual([]);

			expect(getAccountData).not.toHaveBeenCalled();
		});

		describe('when a read does not answer', () => {
			// Settled at the end of each test, so the read under way does not carry into the next one.
			let answer: ((data: undefined) => void) | undefined;

			const unanswered = (): Promise<undefined> =>
				new Promise((resolve) => {
					answer = resolve;
				});

			beforeEach(() => {
				vi.useFakeTimers();
			});

			afterEach(async () => {
				answer?.(undefined);

				await vi.advanceTimersByTimeAsync(0);

				vi.useRealTimers();
			});

			it('should leave the program unnamed once the simulation timeout has passed', async () => {
				vi.mocked(getAccountData).mockImplementation(unanswered);

				let settled = false;

				const names = loadSolProgramNames({ instructions: [route], network }).finally(() => {
					settled = true;
				});

				await vi.advanceTimersByTimeAsync(SOLANA_SIMULATION_TIMEOUT_MILLISECONDS - 1);

				expect(settled).toBeFalsy();

				await vi.advanceTimersByTimeAsync(1);

				await expect(names).resolves.toStrictEqual([route]);

				expect(get(solProgramNameStore)[network]).toStrictEqual({});
			});

			it('should still name the programs that answered in time', async () => {
				vi.mocked(findSolProgramIdlAddress).mockImplementation(({ programAddress }) =>
					Promise.resolve(programAddress === mockSolAddress ? mockSolAddress2 : mockSolAddress3)
				);
				vi.mocked(getAccountData).mockImplementation(({ address }) =>
					address === mockSolAddress2 ? Promise.resolve(new Uint8Array([1, 2, 3])) : unanswered()
				);

				const unread: SolInstructionSummary = { kind: 'unknown', program: mockSolAddress4 };

				const names = loadSolProgramNames({ instructions: [route, unread], network });

				await vi.advanceTimersByTimeAsync(SOLANA_SIMULATION_TIMEOUT_MILLISECONDS);

				await expect(names).resolves.toStrictEqual([{ ...route, programName: 'jupiter' }, unread]);
			});

			it('should ask again in the next review once a read has timed out', async () => {
				vi.mocked(getAccountData).mockImplementationOnce(unanswered);

				const first = loadSolProgramNames({ instructions: [route], network });

				await vi.advanceTimersByTimeAsync(SOLANA_SIMULATION_TIMEOUT_MILLISECONDS);

				await expect(first).resolves.toStrictEqual([route]);

				const second = loadSolProgramNames({ instructions: [route], network });

				await vi.advanceTimersByTimeAsync(0);

				expect(getAccountData).toHaveBeenCalledTimes(2);

				await expect(second).resolves.toStrictEqual([{ ...route, programName: 'jupiter' }]);
			});
		});
	});
});
