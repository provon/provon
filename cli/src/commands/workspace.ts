import { Command, InvalidArgumentError } from 'commander';
import { MEMBERSHIP_ROLES, type MembershipRole } from '@provon/auth/access/roles';
import { CliCommandInputError } from '../cli-errors.js';
import { type CliRuntime } from '../cli-runtime.js';
import { configureCommandIo, runApiAction } from '../command-action.js';
import { writeSuccess } from '../output.js';

interface OrganizationUpdateOptions {
  name?: string;
  slug?: string;
}

interface OrganizationInviteOptions {
  role?: string;
}

interface ProjectCreateOptions {
  organizationId?: string;
  description?: string;
}

interface ProjectUpdateOptions {
  name?: string;
  slug?: string;
  description?: string;
}

interface MemberRoleOptions {
  role: string;
}

export function registerWorkspaceCommands(program: Command, runtime: CliRuntime): void {
  const workspace = new Command('workspace').description(
    'Manage Provon organizations, projects, members, and invitations.',
  );
  configureCommandIo(workspace, runtime);

  workspace.addCommand(organizationCommands(runtime));
  workspace.addCommand(projectCommands(runtime));

  program.addCommand(workspace);
}

function organizationCommands(runtime: CliRuntime): Command {
  const organization = new Command('organizations')
    .alias('orgs')
    .description('Manage organizations.');
  configureCommandIo(organization, runtime);

  const list = organization
    .command('list')
    .description('List organizations available to this credential.');
  list.action(() =>
    runApiAction(runtime, list, async (client) => {
      writeSuccess(runtime, { organizations: await client.listOrganizations<unknown[]>() });
    }),
  );

  const create = organization
    .command('create')
    .description('Create a new organization.')
    .argument('<name>', 'organization name');
  create.action((name: string) =>
    runApiAction(runtime, create, async (client) => {
      writeSuccess(
        runtime,
        await client.createOrganization<unknown>({
          name,
        }),
      );
    }),
  );

  const get = organization
    .command('get')
    .description('Show organization settings, members, and invitations.')
    .argument('<organization-id>', 'organization id');
  get.action((organizationId: string) =>
    runApiAction(runtime, get, async (client) => {
      writeSuccess(runtime, await client.getOrganization<unknown>(organizationId));
    }),
  );

  const update = organization
    .command('update')
    .description('Update organization profile.')
    .argument('<organization-id>', 'organization id')
    .option('--name <name>', 'organization name')
    .option('--slug <slug>', 'organization slug');
  update.action((organizationId: string, options: OrganizationUpdateOptions) =>
    runApiAction(runtime, update, async (client) => {
      const body = {
        ...(options.name ? { name: options.name } : {}),
        ...(options.slug ? { slug: options.slug } : {}),
      };
      if (Object.keys(body).length === 0) {
        throw new CliCommandInputError('organizations.empty_update', 'Provide --name or --slug.');
      }
      writeSuccess(runtime, await client.updateOrganization<unknown>(organizationId, body));
    }),
  );

  const invite = organization
    .command('invite')
    .description('Invite a user to an organization.')
    .argument('<organization-id>', 'organization id')
    .argument('<email>', 'email address of the invitee')
    .option('--role <role>', 'membership role', parseMembershipRole, 'MEMBER');
  invite.action((organizationId: string, email: string, options: OrganizationInviteOptions) =>
    runApiAction(runtime, invite, async (client) => {
      writeSuccess(
        runtime,
        await client.createOrganizationInvitation<unknown>(organizationId, {
          email,
          role: options.role,
        }),
      );
    }),
  );

  const revokeInvitation = organization
    .command('revoke-invitation')
    .description('Revoke a pending organization invitation.')
    .argument('<organization-id>', 'organization id')
    .argument('<invitation-id>', 'invitation id');
  revokeInvitation.action((organizationId: string, invitationId: string) =>
    runApiAction(runtime, revokeInvitation, async (client) => {
      writeSuccess(
        runtime,
        await client.revokeOrganizationInvitation<unknown>(organizationId, invitationId),
      );
    }),
  );

  const setMemberRole = organization
    .command('set-member-role')
    .description('Update an organization member role.')
    .argument('<organization-id>', 'organization id')
    .argument('<member-id>', 'membership id')
    .requiredOption('--role <role>', 'membership role', parseMembershipRole);
  setMemberRole.action((organizationId: string, memberId: string, options: MemberRoleOptions) =>
    runApiAction(runtime, setMemberRole, async (client) => {
      writeSuccess(
        runtime,
        await client.updateOrganizationMemberRole<unknown>(organizationId, memberId, {
          role: options.role,
        }),
      );
    }),
  );

  const removeMember = organization
    .command('remove-member')
    .description('Remove a user from an organization.')
    .argument('<organization-id>', 'organization id')
    .argument('<member-id>', 'membership id');
  removeMember.action((organizationId: string, memberId: string) =>
    runApiAction(runtime, removeMember, async (client) => {
      writeSuccess(
        runtime,
        await client.removeOrganizationMember<unknown>(organizationId, memberId),
      );
    }),
  );

  return organization;
}

function projectCommands(runtime: CliRuntime): Command {
  const project = new Command('projects').description('Manage projects.');
  configureCommandIo(project, runtime);

  const list = project.command('list').description('List projects available to this credential.');
  list.action(() =>
    runApiAction(runtime, list, async (client) => {
      writeSuccess(runtime, { projects: await client.listProjects<unknown[]>() });
    }),
  );

  const create = project
    .command('create')
    .description('Create a new project.')
    .argument('<name>', 'project name')
    .requiredOption('--organization-id <id>', 'organization id')
    .option('--description <text>', 'project description');
  create.action((name: string, options: ProjectCreateOptions) =>
    runApiAction(runtime, create, async (client) => {
      if (!options.organizationId) {
        throw new CliCommandInputError(
          'projects.missing_organization',
          'Organization id is required. Use --organization-id.',
        );
      }
      writeSuccess(
        runtime,
        await client.createProject<unknown>({
          organizationId: options.organizationId,
          name,
          ...(options.description ? { description: options.description } : {}),
        }),
      );
    }),
  );

  const get = project
    .command('get')
    .description('Show project settings and members.')
    .argument('<project-id>', 'project id');
  get.action((projectId: string) =>
    runApiAction(runtime, get, async (client) => {
      writeSuccess(runtime, await client.getProject<unknown>(projectId));
    }),
  );

  const update = project
    .command('update')
    .description('Update project profile.')
    .argument('<project-id>', 'project id')
    .option('--name <name>', 'project name')
    .option('--slug <slug>', 'project slug')
    .option('--description <text>', 'project description');
  update.action((projectId: string, options: ProjectUpdateOptions) =>
    runApiAction(runtime, update, async (client) => {
      const body = {
        ...(options.name ? { name: options.name } : {}),
        ...(options.slug !== undefined ? { slug: options.slug } : {}),
        ...(options.description !== undefined ? { description: options.description } : {}),
      };
      if (Object.keys(body).length === 0) {
        throw new CliCommandInputError(
          'projects.empty_update',
          'Provide --name, --slug, or --description.',
        );
      }
      writeSuccess(runtime, await client.updateProject<unknown>(projectId, body));
    }),
  );

  const deleteCmd = project
    .command('delete')
    .description('Delete a project.')
    .argument('<project-id>', 'project id');
  deleteCmd.action((projectId: string) =>
    runApiAction(runtime, deleteCmd, async (client) => {
      await client.deleteProject<unknown>(projectId);
      writeSuccess(runtime, { projectId, deleted: true });
    }),
  );

  const setMemberRole = project
    .command('set-member-role')
    .description('Set a project member role override.')
    .argument('<project-id>', 'project id')
    .argument('<user-id>', 'user id')
    .requiredOption('--role <role>', 'membership role', parseMembershipRole);
  setMemberRole.action((projectId: string, userId: string, options: MemberRoleOptions) =>
    runApiAction(runtime, setMemberRole, async (client) => {
      writeSuccess(
        runtime,
        await client.setProjectMemberRole<unknown>(projectId, userId, { role: options.role }),
      );
    }),
  );

  const removeMemberRole = project
    .command('remove-member-role')
    .description('Remove a project member role override.')
    .argument('<project-id>', 'project id')
    .argument('<user-id>', 'user id');
  removeMemberRole.action((projectId: string, userId: string) =>
    runApiAction(runtime, removeMemberRole, async (client) => {
      writeSuccess(runtime, await client.removeProjectMemberRole<unknown>(projectId, userId));
    }),
  );

  return project;
}

function parseMembershipRole(value: string): MembershipRole {
  if ((MEMBERSHIP_ROLES as readonly string[]).includes(value)) {
    return value as MembershipRole;
  }
  throw new InvalidArgumentError(`expected one of: ${MEMBERSHIP_ROLES.join(', ')}`);
}
