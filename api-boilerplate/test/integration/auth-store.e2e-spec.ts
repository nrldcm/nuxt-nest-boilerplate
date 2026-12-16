import { authenticationStoreContract } from '@nestjs/authentication/testing';
import type { DataSource } from 'typeorm';
import { TypeOrmAuthenticationStore } from '../../dist/auth/stores/typeorm-auth.store.js';
import { openDataSource } from './db.js';

describe(`TypeOrmAuthenticationStore on ${process.env.DB_TYPE}`, () => {
  let dataSource: DataSource;

  beforeAll(async () => {
    dataSource = await openDataSource();
  });
  afterAll(() => dataSource?.destroy());

  const cases = authenticationStoreContract(
    () => {
      const store = new TypeOrmAuthenticationStore(dataSource);
      return { refreshTokens: store, mfa: store };
    },
    { contracts: ['refreshTokens', 'mfa'], concurrent: true },
  );

  it('has contract cases for both stores', () => {
    expect(cases.some((c) => c.contract === 'refreshTokens')).toBe(true);
    expect(cases.some((c) => c.contract === 'mfa')).toBe(true);
  });

  for (const contractCase of cases) {
    it(contractCase.name, () => contractCase.run());
  }
});
