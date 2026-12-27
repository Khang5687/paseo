import {
  useAddProjectFlowStore,
  type AddProjectFlowStoreState,
} from "@/stores/add-project-flow-store";

export function useOpenAddProject(): AddProjectFlowStoreState["open"] {
  return useAddProjectFlowStore((state) => state.open);
}
