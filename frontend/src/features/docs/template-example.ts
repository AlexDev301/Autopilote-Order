import type { SaveTemplateDto } from '@/api/types';

// Копия backend/docs/supplier-template.example.json - проверена схемой сохранения шаблона на бэкенде.
// При изменении примера в бэкенде обновите и этот файл.
import example from './template-example.json';

export const TEMPLATE_EXAMPLE = example as unknown as SaveTemplateDto;
export const TEMPLATE_EXAMPLE_JSON = JSON.stringify(example, null, 2);
