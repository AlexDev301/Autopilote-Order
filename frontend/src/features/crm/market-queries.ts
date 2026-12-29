import { useQuery } from '@tanstack/react-query';
import { directoryApi } from '@/api/services';

export const directoryKey = ['crm', 'marketplaces'] as const;
export const useDirectory = () => useQuery({ queryKey: directoryKey, queryFn: directoryApi.get });
