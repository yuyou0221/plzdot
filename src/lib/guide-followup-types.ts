export type FollowUp = {
  id: string;
  projectId: string;
  taskNo: number;
  author: string;
  time: string;
  ownerId: string;
  owner: string;
  due: string;
  note: string;
  closed: boolean;
};

export type FollowUpInfo = {
  items: FollowUp[];
  people: { id: string; name: string; roleTitle: string | null }[];
};

export function taskKey(projectId: string, no: number) {
  return projectId + ":" + no;
}
