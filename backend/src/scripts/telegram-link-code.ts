// Код привязки Telegram для существующего пользователя сервиса - без панели.
// Запуск: npm run tg:link-code -- <логин или email>
import { prisma } from '@/lib/prisma';
import { createLinkCode } from '@/modules/telegram/telegram-links.service';

const login = process.argv[2];
if (!login) {
  console.error('Использование: npm run tg:link-code -- <логин или email>');
  process.exit(1);
}
const user = await prisma.user.findFirst({
  where: { OR: [{ username: { equals: login, mode: 'insensitive' } }, { email: login.toLowerCase() }] }
});
if (!user) {
  console.error(`Пользователь «${login}» не найден`);
  process.exit(1);
}
const { code, expiresAt } = await createLinkCode(user.id);
console.log(`Пользователь: ${user.username} (${user.role})`);
console.log(`Отправьте боту:  /start ${code}`);
console.log(`Код действует до ${expiresAt.toLocaleString('ru-RU', { timeZone: 'Europe/Kyiv' })}`);
await prisma.$disconnect();
