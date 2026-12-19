// Одноразово шифрует данные, записанные до включения шифрования.
// Запуск: npm run db:encrypt-existing   (повторный запуск безопасен - зашифрованное пропускается)
import { blindIndex, encrypt, isEncrypted } from '@/lib/crypto';
import { prisma } from '@/lib/prisma';
import { normalizePhone } from '@/modules/crm/salesdrive/salesdrive.mapper';

const enc = (v: string | null) => (v && !isEncrypted(v) ? encrypt(v) : v);

let customers = 0;
for (const c of await prisma.customer.findMany()) {
  const plainPhone = c.phone && !isEncrypted(c.phone) ? normalizePhone(c.phone) : null;
  const changed = !isEncrypted(c.first_name) || (c.last_name && !isEncrypted(c.last_name)) || plainPhone;
  if (!changed) continue;
  await prisma.customer.update({
    where: { id: c.id },
    data: {
      first_name: enc(c.first_name)!,
      last_name: enc(c.last_name),
      ...(plainPhone && { phone: encrypt(plainPhone), phoneHash: blindIndex(plainPhone) })
    }
  }).catch(err => console.warn(`customer #${c.id}: ${err.message} (дубль телефона?)`));
  customers++;
}

let orders = 0;
for (const o of await prisma.order.findMany({
  select: { id: true, recipientName: true, recipientPhone: true, deliveryAddress: true, comment: true, crmPayload: true }
})) {
  const fields = [o.recipientName, o.recipientPhone, o.deliveryAddress, o.comment, o.crmPayload];
  if (fields.every(v => !v || isEncrypted(v))) continue;
  const phone = o.recipientPhone && !isEncrypted(o.recipientPhone) ? normalizePhone(o.recipientPhone) : null;
  await prisma.order.update({
    where: { id: o.id },
    data: {
      recipientName: enc(o.recipientName),
      recipientPhone: phone ? encrypt(phone) : o.recipientPhone,
      ...(phone && { recipientPhoneHash: blindIndex(phone) }),
      deliveryAddress: enc(o.deliveryAddress),
      comment: enc(o.comment),
      crmPayload: enc(o.crmPayload)
    }
  });
  orders++;
}

let suppliers = 0;
for (const s of await prisma.supplier.findMany()) {
  if ([s.authLogin, s.authPassword, s.cookies].every(v => !v || isEncrypted(v))) continue;
  await prisma.supplier.update({
    where: { id: s.id },
    data: { authLogin: enc(s.authLogin), authPassword: enc(s.authPassword), cookies: enc(s.cookies) }
  });
  suppliers++;
}

console.log(`Зашифровано: покупателей ${customers}, заданий ${orders}, поставщиков ${suppliers}`);
await prisma.$disconnect();
