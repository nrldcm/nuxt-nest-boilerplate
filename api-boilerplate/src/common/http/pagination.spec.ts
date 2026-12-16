import { z } from 'zod';
import { pageSchema, paginationQuerySchema, toPage, uuidSchema } from './pagination.js';

describe('paginationQuerySchema', () => {
  it('applies defaults', () => {
    expect(paginationQuerySchema.parse({})).toEqual({ page: 1, limit: 20 });
  });

  it('coerces query-string numbers', () => {
    expect(paginationQuerySchema.parse({ page: '3', limit: '50' })).toEqual({ page: 3, limit: 50 });
  });

  it.each([{ page: '0' }, { page: '-1' }, { page: '1.5' }, { page: 'abc' }, { limit: '0' }, { limit: '101' }, { page: '100001' }])(
    'rejects %j',
    (query) => {
      expect(paginationQuerySchema.safeParse(query).success).toBe(false);
    },
  );

  it('rejects unknown keys', () => {
    expect(paginationQuerySchema.safeParse({ page: '1', sort: 'x' }).success).toBe(false);
  });
});

describe('toPage', () => {
  it('computes total pages', () => {
    expect(toPage(['a', 'b'], 41, { page: 2, limit: 20 })).toEqual({
      items: ['a', 'b'],
      page: 2,
      limit: 20,
      total: 41,
      totalPages: 3,
    });
  });

  it('returns zero pages for an empty result', () => {
    expect(toPage([], 0, { page: 1, limit: 20 }).totalPages).toBe(0);
  });

  it('handles an exact multiple', () => {
    expect(toPage([], 40, { page: 1, limit: 20 }).totalPages).toBe(2);
  });
});

describe('pageSchema', () => {
  const schema = pageSchema(z.object({ id: z.string() }), 'ThingPage');

  it('validates a page', () => {
    expect(schema.safeParse({ items: [{ id: 'x' }], page: 1, limit: 20, total: 1, totalPages: 1 }).success).toBe(true);
    expect(schema.safeParse({ items: [{ id: 1 }], page: 1, limit: 20, total: 1, totalPages: 1 }).success).toBe(false);
  });

  it('registers the component id', () => {
    expect(z.globalRegistry.get(schema)?.id).toBe('ThingPage');
  });
});

describe('uuidSchema', () => {
  it('lower-cases and trims', () => {
    expect(uuidSchema.parse(' 0F8FAD5B-D9CB-469F-A165-70867728950E ')).toBe('0f8fad5b-d9cb-469f-a165-70867728950e');
  });

  it.each(['', 'not-a-uuid', '0f8fad5b-d9cb-469f-a165-70867728950', '0f8fad5bd9cb469fa16570867728950e', "' OR 1=1 --"])(
    'rejects %j',
    (value) => {
      expect(uuidSchema.safeParse(value).success).toBe(false);
    },
  );
});
