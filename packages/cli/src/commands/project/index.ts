import { Command } from "commander";
import { withOutput } from "../../output/index.js";
import { addJsonAndDaemonHostOptions } from "../../utils/command-options.js";
import { runCreateCommand } from "./create.js";
import { runDeleteCommand } from "./delete.js";
import { runIconCommand } from "./icon.js";
import { runLsCommand } from "./ls.js";
import { runRenameCommand } from "./rename.js";

export function createProjectCommand(): Command {
  const project = new Command("project").description("Manage projects");

  addJsonAndDaemonHostOptions(
    project
      .command("create")
      .description("Register a project directory")
      .argument("[path]", "Project directory (default: current directory)"),
  ).action(withOutput(runCreateCommand));

  addJsonAndDaemonHostOptions(project.command("ls").description("List projects")).action(
    withOutput(runLsCommand),
  );

  addJsonAndDaemonHostOptions(
    project
      .command("rename")
      .description("Set a project's user-visible name")
      .argument("<project-id>", "Project id")
      .argument("[name]", "New project name")
      .option("--reset", "Clear the custom name and use the directory name")
      .allowExcessArguments(false),
  ).action(withOutput(runRenameCommand));

  addJsonAndDaemonHostOptions(
    project
      .command("icon")
      .description(
        "Set a project's icon from a picture file (PNG, JPEG, GIF, WebP or ICO, square, up to 1024x1024 and 512 KB), the same as Change icon in the app. No file is added to the repository.",
      )
      .argument("[picture]", "Picture file")
      .option("--automatic", "Drop the custom icon and go back to the automatic one")
      .option("--cwd <dir>", "Directory of the project (default: current directory)")
      .option("--project <project-id>", "Project id, instead of finding it by directory")
      .allowExcessArguments(false),
  ).action(withOutput(runIconCommand));

  addJsonAndDaemonHostOptions(
    project
      .command("delete")
      .description("Delete a project and its workspaces")
      .argument("<project-id>", "Project id")
      .option("--force", "Remove the project even if workspaces have warnings"),
  ).action(withOutput(runDeleteCommand));

  return project;
}
