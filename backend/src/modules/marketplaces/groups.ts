import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { HttpError } from "@/shared/errors/http-error";

const name = z
  .string()
  .trim()
  .min(1, "Введите название группы")
  .max(60)
  .transform((s) => s.replace(/\s+/gu, " ").normalize("NFC"))
  .refine(
    (s) => !["без группы", "все группы"].includes(s.toLowerCase()),
    "Это название занято фильтром. Укажите другое.",
  );
const ids = z
  .array(z.int().positive())
  .max(2000)
  .refine(
    (list) => new Set(list).size === list.length,
    "Кабинет указан дважды",
  );
export const createGroup = z.object({ name, addIds: ids.default([]) }).strict();
export const deleteGroup = z.object({ previousName: name }).strict();
export const editGroup = createGroup
  .extend({ previousName: name, removeIds: ids.default([]) })
  .refine(
    (v) => !v.addIds.some((id) => v.removeIds.includes(id)),
    "Проверьте список кабинетов",
  );
const conflict = () =>
  HttpError.conflict(
    "Группа или состав кабинетов изменились. Откройте список заново.",
  );
export const selectGroup = { id: true, name: true } as const;
export async function saveGroup(
  input: z.infer<typeof createGroup> | z.infer<typeof editGroup>,
  id?: number,
) {
  const data = { name: input.name, nameKey: input.name.toLowerCase() };
  try {
    return await prisma.$transaction(async (tx) => {
      let group;
      if (id !== undefined) {
        if (!("previousName" in input)) throw conflict();
        const updated = await tx.marketplaceGroup.updateMany({
          where: { id, name: input.previousName },
          data,
        });
        if (!updated.count) throw conflict();
        group = { id, name: data.name };
        if (input.removeIds.length) {
          const removed = await tx.marketplaceAccount.updateMany({
            where: { id: { in: input.removeIds }, groupId: id },
            data: { groupId: null },
          });
          if (removed.count !== input.removeIds.length) throw conflict();
        }
      } else {
        group = await tx.marketplaceGroup.create({ data, select: selectGroup });
      }
      // Состав меняется только для отмеченных кабинетов. Расписание и активные проверки сохраняются.
      if (input.addIds.length) {
        const added = await tx.marketplaceAccount.updateMany({
          where: { id: { in: input.addIds }, groupId: null },
          data: { groupId: group.id },
        });
        if (added.count !== input.addIds.length) throw conflict();
      }
      return group;
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002")
      throw HttpError.conflict("Группа с таким названием уже есть.");
    throw e;
  }
}
export async function removeGroup(id: number, previousName: string) {
  const result = await prisma.marketplaceGroup.deleteMany({
    where: { id, name: previousName },
  });
  if (!result.count) throw conflict();
}
