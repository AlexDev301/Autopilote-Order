// Создать администратора из консоли сервера (в т.ч. первого - без открытой регистрации).
// Запуск: npm run user:create-admin -- <email> <логин>
// Пароль: из stdin (echo 'пароль' | npm run user:create-admin -- a@b.c admin),
// с клавиатуры, или пустой ввод - сгенерируется и будет показан один раз.
import { randomToken } from '@/lib/crypto';
import { prisma } from '@/lib/prisma';
import { createAdmin } from '@/modules/auth/auth.service';
import { registerSchema } from '@/modules/auth/auth.schema';
import { createInterface } from 'node:readline/promises';

const [email, username] = process.argv.slice(2);
if (!email || !username) {
  console.error('Использование: npm run user:create-admin -- <email> <логин>');
  process.exit(1);
}

async function readPassword(): Promise<string> {
  if (!process.stdin.isTTY) {
    let data = '';
    for await (const chunk of process.stdin) data += chunk;
    return data.trim();
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question('Пароль (пусто - сгенерировать): ');
  rl.close();
  return answer.trim();
}

let password = await readPassword();
const generated = !password;
// Сгенерированный пароль гарантированно проходит требования (буквы + цифры)
if (generated) password = `${randomToken(12)}a1`;

const parsed = registerSchema.safeParse({ email, username, password });
if (!parsed.success) {
  console.error('Неверные данные:', JSON.stringify(parsed.error.flatten().fieldErrors));
  process.exit(1);
}

try {
  const user = await createAdmin(parsed.data);
  console.log(`Администратор создан: ${user.username} <${user.email}>`);
  if (generated) console.log(`Пароль (показывается один раз): ${password}`);
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
