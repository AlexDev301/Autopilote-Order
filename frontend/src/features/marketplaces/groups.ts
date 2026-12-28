export type MarketGroup = { id: number; name: string };
type Member = { id: number; name: string; groupId: number | null };
export type Directory = { items: Member[]; groups: MarketGroup[] };

export function accountTitle(data: Directory | undefined, item: Member) {
  const group = data?.groups.find(g => g.id === item.groupId);
  return group ? group.name + ' · ' + item.name : item.name;
}
