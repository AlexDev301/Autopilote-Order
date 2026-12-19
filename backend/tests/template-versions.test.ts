import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { HAS_TEST_DB } from './setup';

const { prisma } = await import('@/lib/prisma');
const templates = await import('@/modules/templates/templates.service');
const { saveTemplateSchema } = await import('@/modules/templates/templates.schema');

describe.skipIf(!HAS_TEST_DB)('Удаление версий шаблона', () => {
  beforeEach(async () => {
    await prisma.$executeRawUnsafe('TRUNCATE supplies, suppliers_templates RESTART IDENTITY CASCADE');
  });
  afterAll(() => prisma.$disconnect());

  const dto = (name: string) =>
    saveTemplateSchema.parse({
      name,
      forms: [{ name: 'Вход', pageType: 'LOGIN', steps: [{ name: 'Логин', action: 'FILL', selector: '#l', valueSource: 'credentials.login' }] }]
    });

  async function supplierWithVersions(n: number) {
    const s = await prisma.supplier.create({ data: { name: 'Тест', code: 'T1' } });
    for (let i = 1; i <= n; i++) await templates.save(s.id, dto(`v${i}`));
    return s.id;
  }

  it('одна версия: активную нельзя (409), неактивную - со страницами и шагами', async () => {
    const id = await supplierWithVersions(3);
    const list = await templates.listVersions(id);
    const active = list.find(v => v.isActive)!;
    const old = list.find(v => v.version === 1)!;
    await expect(templates.deleteVersion(id, active.id)).rejects.toMatchObject({ status: 409 });
    expect(await templates.deleteVersion(id, old.id)).toEqual({ deleted: 1 });
    expect(await prisma.supplierForm.count({ where: { supplierTemplateId: old.id } })).toBe(0);
    expect((await templates.listVersions(id)).map(v => v.version)).toEqual([3, 2]);
    // Чужая версия не находится
    const other = await supplierWithVersions(1);
    await expect(templates.deleteVersion(other, list[1]!.id)).rejects.toMatchObject({ status: 404 });
  });

  it('массово: активные пропускаются; очистка оставляет активную и N последних', async () => {
    const id = await supplierWithVersions(6);
    const list = await templates.listVersions(id);
    const active = list.find(v => v.isActive)!;
    const r = await templates.deleteVersions(id, [active.id, list.find(v => v.version === 1)!.id, 9999]);
    expect(r).toEqual({ deleted: 1, skippedActive: [active.id], notFound: [9999] });
    expect(await templates.cleanupVersions(id, 2)).toEqual({ deleted: 2 }); // v2, v3
    expect((await templates.listVersions(id)).map(v => v.version)).toEqual([6, 5, 4]);
    // Активный шаблон для BAS не тронут
    expect((await templates.getActive(id)).template?.version).toBe(6);
  });
});
