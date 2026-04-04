require('dotenv').config();

const {
  Client,
  GatewayIntentBits,
  Partials,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  EmbedBuilder,
  SlashCommandBuilder,
  REST,
  Routes,
  PermissionFlagsBits,
  Events,
} = require('discord.js');
const fs = require('fs');
const path = require('path');

// ========================================
// Config
// ========================================
// Never hardcode secrets in source code.
const TOKEN = process.env.DISCORD_BOT_TOKEN;
const CLIENT_ID = process.env.DISCORD_CLIENT_ID;
const GUILD_ID = process.env.DISCORD_GUILD_ID;
const ADMIN_ROLE_ID = process.env.ADMIN_ROLE_ID || '0'; // set '0' to disable role check

// Channel IDs
const REQUEST_CHANNEL_ID = process.env.REQUEST_CHANNEL_ID;
const REVIEW_CHANNEL_ID = process.env.REVIEW_CHANNEL_ID;

// ========================================
// File paths
// ========================================
const DATA_DIR = __dirname;
const REQUESTS_FILE = path.join(DATA_DIR, 'requests.json');
const BOARD_FILE = path.join(DATA_DIR, 'board.json');

// ========================================
// Utilities
// ========================================
function nowText() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function ensureJsonFile(filePath, fallback) {
  if (!fs.existsSync(filePath)) {
    fs.writeFileSync(filePath, JSON.stringify(fallback, null, 2), 'utf8');
  }
}

function loadJson(filePath, fallback) {
  ensureJsonFile(filePath, fallback);
  const raw = fs.readFileSync(filePath, 'utf8');
  if (!raw.trim()) return fallback;
  try {
    return JSON.parse(raw);
  } catch (error) {
    console.error(`JSON parse error: ${filePath}`, error);
    return fallback;
  }
}

function saveJson(filePath, value) {
  fs.writeFileSync(filePath, JSON.stringify(value, null, 2), 'utf8');
}

function loadRequests() {
  return loadJson(REQUESTS_FILE, []);
}

function saveRequests(requests) {
  saveJson(REQUESTS_FILE, requests);
}

function loadBoard() {
  return loadJson(BOARD_FILE, {});
}

function saveBoard(board) {
  saveJson(BOARD_FILE, board);
}

function nextRequestId(requests) {
  if (requests.length === 0) return 1;
  return Math.max(...requests.map((r) => Number(r.id) || 0)) + 1;
}

function getQueueOrder(request) {
  return Number.isFinite(Number(request.queueOrder)) ? Number(request.queueOrder) : Number(request.id) || 0;
}

function ensureQueueOrders(requests) {
  let changed = false;
  for (const request of requests) {
    if (!Number.isFinite(Number(request.queueOrder))) {
      request.queueOrder = Number(request.id) || 0;
      changed = true;
    }
  }
  if (changed) saveRequests(requests);
  return requests;
}

function isConfiguredChannelId(id) {
  return Boolean(id) && /^\d{17,20}$/.test(String(id));
}

function isAdmin(member) {
  if (!member) return false;
  if (member.permissions?.has(PermissionFlagsBits.Administrator)) return true;
  if (ADMIN_ROLE_ID !== '0') {
    return member.roles?.cache?.has(ADMIN_ROLE_ID);
  }
  return false;
}

function formatStatus(status) {
  const map = {
    pending: '審査待ち',
    priced: '料金案内済み',
    paid: '支払い済み ✅',
    closed: '完了',
    declined: '辞退 / 却下',
  };
  return map[status] || status;
}

function createPublicPanelEmbed() {
  return new EmbedBuilder()
    .setTitle('リクエスト受付 / Request Form')
    .setDescription(
      '下のボタンから、匿名または名前ありで依頼できます。\nYou can submit your request anonymously or with your name using the buttons below.\n\n' +
      '「匿名でSkeb風リクエスト / Anonymous Request」を押すと匿名で送信されます。\nClick “匿名でSkeb風リクエスト / Anonymous Request” to submit anonymously.\n\n' +
      '「リクエスト / Request」を押すと名前ありで送信されます。\nClick “リクエスト / Request” to submit with your name.\n\n' +
      '依頼内容と公開OK / NGを入力してください。\nPlease enter the request details and select Public: OK / Not OK.\n\n' +
      '管理者が確認後、料金と支払い方法を案内します。\nAn administrator will review your request and provide pricing and payment instructions.'
    );
}

function createAdminEmbed(request) {
  let title = `依頼 #${request.id}`;
  if (request.status === 'paid') title += ' [支払い済み ✅]';
  if (request.status === 'closed') title += ' [完了]';
  if (request.status === 'declined') title += ' [辞退]';

  const embed = new EmbedBuilder()
    .setTitle(title)
    .setDescription(request.content)
    .addFields(
      { name: 'キャラ名', value: request.characterName || '未記入', inline: true },
      { name: '公開', value: request.publicOk ? 'OK' : 'NG', inline: true },
      { name: '状態', value: formatStatus(request.status), inline: true },
      { name: '送信方法', value: request.anonymous ? '匿名 / Anonymous' : 'リクエスト / Request', inline: true },
      { name: '依頼者', value: `${request.userTag}\nID: ${request.userId}`, inline: false }
    )
    .setFooter({ text: `作成: ${request.createdAt} | 更新: ${request.updatedAt}` });

  if (request.priceText) embed.addFields({ name: '料金', value: request.priceText, inline: true });
  if (request.paymentText) embed.addFields({ name: '支払い案内', value: request.paymentText, inline: false });
  if (request.paidCheckedAt) {
    embed.addFields({
      name: '支払い確認',
      value: `${request.paidCheckedAt}\n確認者ID: ${request.paidCheckedBy || '不明'}`,
      inline: false,
    });
  }
  if (request.note) embed.addFields({ name: '管理メモ', value: request.note, inline: false });

  return embed;
}

function buildQueueOrders(requests) {
  return requests
    .filter((r) => ['pending', 'priced', 'paid'].includes(r.status))
    .sort((a, b) => getQueueOrder(a) - getQueueOrder(b) || a.id - b.id);
}

function normalizeQueueOrders(requests) {
  const active = buildQueueOrders(requests);
  active.forEach((request, index) => {
    request.queueOrder = index + 1;
  });
}

function formatQueueBoard(requests) {
  const active = buildQueueOrders(requests);
  if (active.length === 0) {
    return '【現在の依頼順 / Current queue】\n\n依頼はまだありません。\nThere are no requests yet.';
  }

  const nums = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣', '🔟'];
  return '【現在の依頼順 / Current queue】\n\n' + active.map((r, i) => {
    const n = nums[i] || `${i + 1}`;
    const pub = r.publicOk ? '' : '（非公開希望 / Private requested）';
    const character = (r.characterName || '未記入').replace(/\n/g, ' ');
    return `${n} 依頼 - Request #${r.id}\nキャラ名: ${character}${pub ? `\n${pub}` : ''}`;
  }).join('\n\n');
}

function createQueuePanelComponents() {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('queue_add').setLabel('追加').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId('queue_edit').setLabel('編集').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId('queue_done').setLabel('完了').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId('queue_refresh').setLabel('更新').setStyle(ButtonStyle.Secondary),
    ),
  ];
}

function createRequestPanelComponents() {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId('request_open_button_anonymous')
        .setLabel('匿名でSkeb風リクエスト / Anonymous Request')
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId('request_open_button_named')
        .setLabel('リクエスト / Request')
        .setStyle(ButtonStyle.Success)
    ),
  ];
}

function createAdminActionComponents(requestId) {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`admin_price_${requestId}`).setLabel('料金を送る').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId(`admin_paid_${requestId}`).setLabel('支払い済み切替').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`admin_note_${requestId}`).setLabel('メモ').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`admin_decline_${requestId}`).setLabel('辞退').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(`admin_close_${requestId}`).setLabel('完了').setStyle(ButtonStyle.Secondary),
    ),
  ];
}

function getRequesterNickname(request) {
  return request.requesterNickname || request.requesterDisplayName || request.userTag || '不明';
}

function getRequesterAvatarUrl(request) {
  return request.requesterAvatarUrl || null;
}

function createRequesterDmEmbed(request, title, description, extraFields = []) {
  const embed = new EmbedBuilder()
    .setTitle(title)
    .setDescription(description)
    .addFields(
      { name: '受付番号 / Request ID', value: `#${request.id}`, inline: true },
      { name: '送信方法 / Submission type', value: request.anonymous ? '匿名 / Anonymous' : 'リクエスト / Request', inline: true },
      { name: 'サーバーニックネーム / Server nickname', value: getRequesterNickname(request), inline: true },
      { name: 'アカウント / Account', value: request.userTag || '不明', inline: false },
      ...extraFields
    )
    .setFooter({ text: `Request #${request.id}` });

  const avatarUrl = getRequesterAvatarUrl(request);
  if (avatarUrl) embed.setThumbnail(avatarUrl);
  return embed;
}

async function safeDM(user, payload) {
  try {
    if (typeof payload === 'string') {
      await user.send(payload);
    } else {
      await user.send(payload);
    }
    return true;
  } catch (error) {
    console.error('DM send error:', error);
    return false;
  }
}

async function updateQueueBoardMessage(client, guildId) {
  const board = loadBoard();
  const current = board[guildId];
  if (!current?.channelId || !current?.messageId) return;

  try {
    const channel = await client.channels.fetch(current.channelId);
    if (!channel) return;
    const message = await channel.messages.fetch(current.messageId);
    const requests = ensureQueueOrders(loadRequests());
    normalizeQueueOrders(requests);
    saveRequests(requests);
    await message.edit({ content: formatQueueBoard(requests) });
  } catch (error) {
    console.error('Queue board update error:', error);
  }
}

async function refreshAdminMessage(client, requestId) {
  const requests = loadRequests();
  const request = requests.find((r) => r.id === requestId);
  if (!request || !request.adminMessageId || !isConfiguredChannelId(REVIEW_CHANNEL_ID)) return;

  try {
    const channel = await client.channels.fetch(REVIEW_CHANNEL_ID);
    if (!channel) return;
    const message = await channel.messages.fetch(request.adminMessageId);
    await message.edit({
      embeds: [createAdminEmbed(request)],
      components: createAdminActionComponents(requestId),
    });
  } catch (error) {
    console.error('Admin message refresh error:', error);
  }
}

async function silentAcknowledge(interaction) {
  try {
    if (!interaction.deferred && !interaction.replied) {
      await interaction.deferReply({ ephemeral: true });
    }
    await interaction.deleteReply();
  } catch (error) {
    console.error('silentAcknowledge error:', error);
  }
}

async function respondEphemeral(interaction, options) {
  const payload = typeof options === 'string' ? { content: options } : { ...options };
  if (!Object.prototype.hasOwnProperty.call(payload, 'ephemeral')) {
    payload.ephemeral = true;
  }

  try {
    if (interaction.deferred) {
      const { ephemeral, ...editPayload } = payload;
      return await interaction.editReply(editPayload);
    }
    if (interaction.replied) {
      return await interaction.followUp(payload);
    }
    return await respondEphemeral(interaction, payload);
  } catch (error) {
    console.error('respondEphemeral error:', error);
    throw error;
  }
}

function validateStartupConfig() {
  const problems = [];
  if (!TOKEN) problems.push('DISCORD_BOT_TOKEN is missing.');
  if (!isConfiguredChannelId(CLIENT_ID)) problems.push('DISCORD_CLIENT_ID is invalid or not set.');
  if (!isConfiguredChannelId(GUILD_ID)) problems.push('DISCORD_GUILD_ID is invalid or not set.');
  if (!isConfiguredChannelId(REVIEW_CHANNEL_ID)) problems.push('REVIEW_CHANNEL_ID is invalid or not set.');
  return problems;
}

// ========================================
// Discord client
// ========================================
const client = new Client({
  intents: [GatewayIntentBits.Guilds],
  partials: [Partials.Channel],
});

client.once(Events.ClientReady, async () => {
  console.log(`Logged in as: ${client.user.tag}`);

  const configProblems = validateStartupConfig();
  if (configProblems.length > 0) {
    console.error('Startup configuration error(s):');
    for (const problem of configProblems) console.error(`- ${problem}`);
    return;
  }

  const commands = [
    new SlashCommandBuilder().setName('panel').setDescription('匿名依頼受付パネルを設置 / Create request panel'),
    new SlashCommandBuilder().setName('status').setDescription('依頼の状態を確認 / Check request status').addIntegerOption(opt =>
      opt.setName('request_id').setDescription('依頼番号 / Request ID').setRequired(true)
    ),
    new SlashCommandBuilder().setName('list_pending').setDescription('確認対象の依頼一覧を表示 / Show active requests'),
    new SlashCommandBuilder().setName('dm_user').setDescription('依頼者へ個別DMを送る / Send DM to requester')
      .addIntegerOption(opt => opt.setName('request_id').setDescription('依頼番号 / Request ID').setRequired(true))
      .addStringOption(opt => opt.setName('message').setDescription('送る内容 / Message').setRequired(true)),
    new SlashCommandBuilder().setName('rebuild').setDescription('依頼の管理メッセージを再作成 / Rebuild admin message')
      .addIntegerOption(opt => opt.setName('request_id').setDescription('依頼番号 / Request ID').setRequired(true)),
    new SlashCommandBuilder().setName('setboard').setDescription('依頼順一覧を設置 / Create queue board'),
    new SlashCommandBuilder().setName('queue_panel').setDescription('依頼順管理パネルを設置 / Create queue control panel'),
    new SlashCommandBuilder().setName('sync_commands').setDescription('スラッシュコマンドを再同期 / Resync slash commands'),
  ].map(c => c.toJSON());

  try {
    const rest = new REST({ version: '10' }).setToken(TOKEN);
    await rest.put(Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID), { body: commands });
    console.log(`Slash commands synced: ${commands.length}`);
  } catch (error) {
    console.error('Command registration error:', error);
  }
});

client.on('interactionCreate', async (interaction) => {
  try {
    if (interaction.isChatInputCommand()) {
      const member = interaction.member;

      if (interaction.commandName === 'panel') {
        if (!isAdmin(member)) {
          await respondEphemeral(interaction, { content: '管理者のみ使えます。\nAdmins only.', ephemeral: true });
          return;
        }
        if (REQUEST_CHANNEL_ID !== 'ここに依頼受付チャンネルID' && interaction.channelId !== REQUEST_CHANNEL_ID) {
          await respondEphemeral(interaction, { content: 'このコマンドは依頼受付チャンネルで使ってください。\nPlease use this command in the request channel.', ephemeral: true });
          return;
        }
        await interaction.deferReply({ ephemeral: true });
        const msg = await interaction.channel.send({
          embeds: [createPublicPanelEmbed()],
          components: createRequestPanelComponents(),
        });
        await respondEphemeral(interaction, { content: `パネルを作成しました。メッセージID: ${msg.id}\nPanel created. Message ID: ${msg.id}`, ephemeral: true });
        return;
      }

      if (interaction.commandName === 'status') {
        await interaction.deferReply({ ephemeral: true });
        const requestId = interaction.options.getInteger('request_id', true);
        const requests = loadRequests();
        const request = requests.find((r) => r.id === requestId);
        if (!request) {
          await respondEphemeral(interaction, { content: 'その依頼は見つかりません。\nThat request could not be found.', ephemeral: true });
          return;
        }
        if (request.userId !== interaction.user.id && !isAdmin(member)) {
          await respondEphemeral(interaction, { content: 'その依頼を見る権限がありません。\nYou do not have permission to view that request.', ephemeral: true });
          return;
        }
        await respondEphemeral(interaction, { embeds: [createAdminEmbed(request)], ephemeral: true });
        return;
      }

      if (interaction.commandName === 'list_pending') {
        if (!isAdmin(member)) {
          await respondEphemeral(interaction, { content: '管理者のみ使えます。\nAdmins only.', ephemeral: true });
          return;
        }
        const rows = buildQueueOrders(ensureQueueOrders(loadRequests())).slice(0, 20);
        if (rows.length === 0) {
          await respondEphemeral(interaction, { content: '現在、確認対象の依頼はありません。\nThere are no active requests right now.', ephemeral: true });
          return;
        }
        const lines = rows.map((r, i) => `${i + 1}. #${r.id} | ${formatStatus(r.status)} | ${r.userTag} | ${r.createdAt}`);
        await respondEphemeral(interaction, { content: '```\n' + lines.join('\n') + '\n```', ephemeral: true });
        return;
      }

      if (interaction.commandName === 'dm_user') {
        if (!isAdmin(member)) {
          await respondEphemeral(interaction, { content: '管理者のみ使えます。\nAdmins only.', ephemeral: true });
          return;
        }
        await interaction.deferReply({ ephemeral: true });
        const requestId = interaction.options.getInteger('request_id', true);
        const message = interaction.options.getString('message', true);
        const requests = loadRequests();
        const request = requests.find((r) => r.id === requestId);
        if (!request) {
          await respondEphemeral(interaction, { content: '依頼が見つかりません。\nRequest not found.', ephemeral: true });
          return;
        }
        const user = await client.users.fetch(request.userId);
        const sent = await safeDM(user, {
          content: `依頼 - Request #${requestId}`,
          embeds: [createRequesterDmEmbed(request, '管理者からのメッセージ / Message from Admin', message)],
        });
        await respondEphemeral(interaction, { content: sent ? '依頼者へDMを送りました。\nDM sent to the requester.' : 'DM送信に失敗しました。\nFailed to send DM.', ephemeral: true });
        return;
      }

      if (interaction.commandName === 'rebuild') {
        if (!isAdmin(member)) {
          await respondEphemeral(interaction, { content: '管理者のみ使えます。\nAdmins only.', ephemeral: true });
          return;
        }
        if (!isConfiguredChannelId(REVIEW_CHANNEL_ID)) {
          await respondEphemeral(interaction, { content: 'REVIEW_CHANNEL_ID が未設定です。\nREVIEW_CHANNEL_ID is not configured.', ephemeral: true });
          return;
        }
        await interaction.deferReply({ ephemeral: true });
        const requestId = interaction.options.getInteger('request_id', true);
        const requests = loadRequests();
        const request = requests.find((r) => r.id === requestId);
        if (!request) {
          await respondEphemeral(interaction, { content: '依頼が見つかりません。\nRequest not found.', ephemeral: true });
          return;
        }
        const reviewChannel = await client.channels.fetch(REVIEW_CHANNEL_ID);
        const msg = await reviewChannel.send({
          embeds: [createAdminEmbed(request)],
          components: createAdminActionComponents(requestId),
        });
        request.adminMessageId = msg.id;
        request.updatedAt = nowText();
        saveRequests(requests);
        await respondEphemeral(interaction, { content: `管理メッセージを再作成しました。message_id=${msg.id}\nAdmin message rebuilt. message_id=${msg.id}`, ephemeral: true });
        return;
      }

      if (interaction.commandName === 'setboard') {
        if (!isAdmin(member)) {
          await respondEphemeral(interaction, { content: '管理者のみ使えます。\nAdmins only.', ephemeral: true });
          return;
        }
        await interaction.deferReply({ ephemeral: true });
        const requests = ensureQueueOrders(loadRequests());
        normalizeQueueOrders(requests);
        saveRequests(requests);
        const message = await interaction.channel.send({ content: formatQueueBoard(requests) });
        const board = loadBoard();
        board[interaction.guildId] = {
          channelId: interaction.channelId,
          messageId: message.id,
        };
        saveBoard(board);
        await respondEphemeral(interaction, { content: '依頼順一覧を設置しました。\nQueue board created.', ephemeral: true });
        return;
      }

      if (interaction.commandName === 'queue_panel') {
        if (!isAdmin(member)) {
          await respondEphemeral(interaction, { content: '管理者のみ使えます。\nAdmins only.', ephemeral: true });
          return;
        }
        await interaction.deferReply({ ephemeral: true });
        await interaction.channel.send({
          content: '【依頼順管理パネル / Queue Control Panel】',
          components: createQueuePanelComponents(),
        });
        await respondEphemeral(interaction, { content: '依頼順管理パネルを設置しました。\nQueue control panel created.', ephemeral: true });
        return;
      }

      if (interaction.commandName === 'sync_commands') {
        if (!isAdmin(member)) {
          await respondEphemeral(interaction, { content: '管理者のみ使えます。\nAdmins only.', ephemeral: true });
          return;
        }
        await interaction.deferReply({ ephemeral: true });
        const commands = [
          new SlashCommandBuilder().setName('panel').setDescription('匿名依頼受付パネルを設置 / Create request panel'),
          new SlashCommandBuilder().setName('status').setDescription('依頼の状態を確認 / Check request status').addIntegerOption(opt =>
            opt.setName('request_id').setDescription('依頼番号 / Request ID').setRequired(true)
          ),
          new SlashCommandBuilder().setName('list_pending').setDescription('確認対象の依頼一覧を表示 / Show active requests'),
          new SlashCommandBuilder().setName('dm_user').setDescription('依頼者へ個別DMを送る / Send DM to requester')
            .addIntegerOption(opt => opt.setName('request_id').setDescription('依頼番号 / Request ID').setRequired(true))
            .addStringOption(opt => opt.setName('message').setDescription('送る内容 / Message').setRequired(true)),
          new SlashCommandBuilder().setName('rebuild').setDescription('依頼の管理メッセージを再作成 / Rebuild admin message')
            .addIntegerOption(opt => opt.setName('request_id').setDescription('依頼番号 / Request ID').setRequired(true)),
          new SlashCommandBuilder().setName('setboard').setDescription('依頼順一覧を設置 / Create queue board'),
          new SlashCommandBuilder().setName('queue_panel').setDescription('依頼順管理パネルを設置 / Create queue control panel'),
          new SlashCommandBuilder().setName('sync_commands').setDescription('スラッシュコマンドを再同期 / Resync slash commands'),
        ].map(c => c.toJSON());

        const rest = new REST({ version: '10' }).setToken(TOKEN);
        await rest.put(Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID), { body: commands });
        await respondEphemeral(interaction, { content: 'スラッシュコマンドを再同期しました。\nSlash commands have been resynced.', ephemeral: true });
        return;
      }
    }

    if (interaction.isButton() && ['request_open_button_anonymous', 'request_open_button_named'].includes(interaction.customId)) {
      const isAnonymous = interaction.customId === 'request_open_button_anonymous';
      const modal = new ModalBuilder()
        .setCustomId(`request_modal_submit_${isAnonymous ? 'anonymous' : 'named'}`)
        .setTitle(isAnonymous ? '匿名リクエスト / Anonymous Request' : 'リクエスト / Request');

      const contentInput = new TextInputBuilder()
        .setCustomId('request_content')
        .setLabel('依頼内容 / Request details')
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(true)
        .setMaxLength(4000)
        .setPlaceholder('依頼内容を入力してください。 / Please enter the request details.');

      const publicInput = new TextInputBuilder()
        .setCustomId('request_public')
        .setLabel('公開OK / NG / Public: OK / Not OK')
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setMaxLength(2)
        .setPlaceholder('OK or NG');

      const characterInput = new TextInputBuilder()
        .setCustomId('request_character')
        .setLabel('キャラ名 / Character name')
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setMaxLength(100)
        .setPlaceholder('オリジナルの場合はオリジナル / If original, enter Original');

      modal.addComponents(
        new ActionRowBuilder().addComponents(contentInput),
        new ActionRowBuilder().addComponents(publicInput),
        new ActionRowBuilder().addComponents(characterInput),
      );

      await interaction.showModal(modal);
      return;
    }

    if (interaction.isButton()) {
      if (interaction.customId === 'queue_refresh') {
        await interaction.deferUpdate();
        await updateQueueBoardMessage(client, interaction.guildId);
        return;
      }

      if (interaction.customId === 'queue_add') {
        if (!isAdmin(interaction.member)) {
          await respondEphemeral(interaction, { content: '管理者のみ使えます。\nAdmins only.', ephemeral: true });
          return;
        }
        const modal = new ModalBuilder().setCustomId('queue_add_modal').setTitle('依頼順へ追加 / Add to queue');
        const requestIdInput = new TextInputBuilder()
          .setCustomId('queue_request_id')
          .setLabel('追加する依頼番号 / Request ID to add')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMaxLength(10);
        modal.addComponents(new ActionRowBuilder().addComponents(requestIdInput));
        await interaction.showModal(modal);
        return;
      }

      if (interaction.customId === 'queue_edit') {
        if (!isAdmin(interaction.member)) {
          await respondEphemeral(interaction, { content: '管理者のみ使えます。\nAdmins only.', ephemeral: true });
          return;
        }
        const modal = new ModalBuilder().setCustomId('queue_edit_modal').setTitle('依頼順を並び替え / Reorder queue');
        const fromInput = new TextInputBuilder()
          .setCustomId('from_number')
          .setLabel('移動する現在の番号 / Current position')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMaxLength(10);
        const toInput = new TextInputBuilder()
          .setCustomId('to_number')
          .setLabel('移動先の番号 / New position')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMaxLength(10);
        modal.addComponents(
          new ActionRowBuilder().addComponents(fromInput),
          new ActionRowBuilder().addComponents(toInput)
        );
        await interaction.showModal(modal);
        return;
      }

      if (interaction.customId === 'queue_done') {
        if (!isAdmin(interaction.member)) {
          await respondEphemeral(interaction, { content: '管理者のみ使えます。\nAdmins only.', ephemeral: true });
          return;
        }
        const modal = new ModalBuilder().setCustomId('queue_done_modal').setTitle('依頼を完了扱いにする / Mark request complete');
        const numberInput = new TextInputBuilder()
          .setCustomId('done_number')
          .setLabel('完了する一覧番号 / Queue number to complete')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMaxLength(10);
        modal.addComponents(new ActionRowBuilder().addComponents(numberInput));
        await interaction.showModal(modal);
        return;
      }
    }

    if (interaction.isButton() && interaction.customId.startsWith('admin_')) {
      if (!isAdmin(interaction.member)) {
        await respondEphemeral(interaction, { content: '管理者のみ操作できます。\nAdmins only.', ephemeral: true });
        return;
      }

      const [, action, requestIdRaw] = interaction.customId.split('_');
      const requestId = Number(requestIdRaw);
      const requests = loadRequests();
      const request = requests.find((r) => r.id === requestId);

      if (!request) {
        await respondEphemeral(interaction, { content: '依頼が見つかりません。\nRequest not found.', ephemeral: true });
        return;
      }

      if (action === 'price') {
        const modal = new ModalBuilder()
          .setCustomId(`price_modal_${requestId}`)
          .setTitle('料金と支払い案内を送る / Send price and payment info');

        const priceInput = new TextInputBuilder()
          .setCustomId('price_text')
          .setLabel('料金 / Price')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMaxLength(200)
          .setPlaceholder('料金を入力してください / Enter the price');

        const paymentInput = new TextInputBuilder()
          .setCustomId('payment_text')
          .setLabel('支払い方法・案内 / Payment instructions')
          .setStyle(TextInputStyle.Paragraph)
          .setRequired(true)
          .setMaxLength(1500)
          .setPlaceholder('支払い方法・案内を入力してください / Enter payment instructions');

        modal.addComponents(
          new ActionRowBuilder().addComponents(priceInput),
          new ActionRowBuilder().addComponents(paymentInput)
        );

        await interaction.showModal(modal);
        return;
      }

      if (action === 'paid') {
        await interaction.deferReply({ ephemeral: true });
        if (request.status === 'paid') {
          request.status = request.priceText ? 'priced' : 'pending';
          request.paidCheckedBy = null;
          request.paidCheckedAt = null;
        } else {
          request.status = 'paid';
          request.paidCheckedBy = interaction.user.id;
          request.paidCheckedAt = nowText();
          const user = await client.users.fetch(request.userId);
          await safeDM(user, {
            embeds: [createRequesterDmEmbed(
              request,
              'お支払い確認 / Payment Confirmed',
              'ありがとう！ お支払いを確認できました。これで受付完了です。依頼開始するとスケッチが公開されますので、それまでお待ちください。\n\nThank you! Payment confirmed. The sketch will be posted when work begins—please wait.'
            )],
          });
        }
        request.updatedAt = nowText();
        saveRequests(requests);
        await refreshAdminMessage(client, requestId);
        await updateQueueBoardMessage(client, interaction.guildId);
        await respondEphemeral(interaction, { content: `状態を ${formatStatus(request.status)} に更新しました。\nStatus updated to ${formatStatus(request.status)}.`, ephemeral: true });
        return;
      }

      if (action === 'note') {
        const modal = new ModalBuilder().setCustomId(`note_modal_${requestId}`).setTitle('管理メモを保存 / Save admin note');
        const noteInput = new TextInputBuilder()
          .setCustomId('note_text')
          .setLabel('メモ / Note')
          .setStyle(TextInputStyle.Paragraph)
          .setRequired(true)
          .setMaxLength(1500)
          .setPlaceholder('管理メモを入力してください / Enter an admin note');
        modal.addComponents(new ActionRowBuilder().addComponents(noteInput));
        await interaction.showModal(modal);
        return;
      }

      if (action === 'decline') {
        await interaction.deferReply({ ephemeral: true });
        request.status = 'declined';
        request.updatedAt = nowText();
        saveRequests(requests);
        const user = await client.users.fetch(request.userId);
        await safeDM(user, {
          embeds: [createRequesterDmEmbed(
            request,
            '今回はお受けできませんでした / Unable to Accept This Time',
            `依頼 #${requestId} は今回はお受けできませんでした。\n\nWe are unable to accept Request #${requestId} at this time.`
          )],
        });
        await refreshAdminMessage(client, requestId);
        await updateQueueBoardMessage(client, interaction.guildId);
        await respondEphemeral(interaction, { content: '辞退に更新しました。\nMarked as declined.', ephemeral: true });
        return;
      }

      if (action === 'close') {
        await interaction.deferReply({ ephemeral: true });
        request.status = 'closed';
        request.updatedAt = nowText();
        saveRequests(requests);
        await refreshAdminMessage(client, requestId);
        await updateQueueBoardMessage(client, interaction.guildId);
        await respondEphemeral(interaction, { content: '完了に更新しました。\nMarked as completed.', ephemeral: true });
        return;
      }
    }

    if (interaction.isModalSubmit()) {
      if (interaction.customId === 'request_modal_submit_anonymous' || interaction.customId === 'request_modal_submit_named') {
        await interaction.deferReply({ ephemeral: true });
        const isAnonymous = interaction.customId === 'request_modal_submit_anonymous';
        const content = interaction.fields.getTextInputValue('request_content').trim();
        const publicValue = interaction.fields.getTextInputValue('request_public').trim().toUpperCase();
        const characterName = interaction.fields.getTextInputValue('request_character').trim();
        if (!['OK', 'NG'].includes(publicValue)) {
          await respondEphemeral(interaction, { content: '公開欄は OK または NG で入力してください。\nPlease enter OK or NG in the public field.', ephemeral: true });
          return;
        }

        if (!isConfiguredChannelId(REVIEW_CHANNEL_ID)) {
          await respondEphemeral(interaction, { content: 'レビュー用チャンネルIDが未設定です。管理者に連絡してください。\nThe review channel ID is not configured. Please contact an administrator.', ephemeral: true });
          return;
        }

        const requests = ensureQueueOrders(loadRequests());
        const id = nextRequestId(requests);
        const maxQueue = requests.reduce((max, r) => Math.max(max, getQueueOrder(r)), 0);
        const requesterDisplayName = interaction.member?.displayName || interaction.user.globalName || interaction.user.username || interaction.user.tag;
        const requesterNickname = interaction.member?.nickname || requesterDisplayName;
        const requesterAvatarUrl = interaction.user.displayAvatarURL({ extension: 'png', size: 256 });

        const request = {
          id,
          userId: interaction.user.id,
          userTag: interaction.user.tag,
          requesterDisplayName,
          requesterNickname,
          requesterAvatarUrl,
          anonymous: isAnonymous,
          content,
          characterName,
          publicOk: publicValue === 'OK',
          status: 'pending',
          priceText: '',
          paymentText: '',
          note: '',
          adminMessageId: null,
          paidCheckedBy: null,
          paidCheckedAt: null,
          createdAt: nowText(),
          updatedAt: nowText(),
          queueOrder: maxQueue + 1,
        };
        requests.push(request);
        saveRequests(requests);

        const reviewChannel = await client.channels.fetch(REVIEW_CHANNEL_ID);
        const msg = await reviewChannel.send({
          embeds: [createAdminEmbed(request)],
          components: createAdminActionComponents(id),
        });
        request.adminMessageId = msg.id;
        request.updatedAt = nowText();
        saveRequests(requests);

        if (!isAnonymous) {
          const user = await client.users.fetch(request.userId);
          await safeDM(user, {
            embeds: [createRequesterDmEmbed(
              request,
              'リクエストを受け付けました / Request Received',
              '通常のリクエストとして受け付けました。管理者が内容を確認して、料金と支払い方法をお送りします。\n\nYour request has been received as a standard request. An administrator will review it and send pricing and payment instructions.'
            )],
          });
        }

        await updateQueueBoardMessage(client, interaction.guildId);
        await respondEphemeral(interaction, {
          content: `依頼を送信しました。受付番号は #${id} です。\n送信方法: ${isAnonymous ? '匿名' : 'リクエスト'}\n管理者が内容を確認して料金を案内します。\n\nYour request has been submitted. Your request number is #${id}.\nSubmission type: ${isAnonymous ? 'Anonymous Request' : 'Request'}\nAn administrator will review it and send you the price.`,
          ephemeral: true,
        });
        return;
      }

      if (interaction.customId.startsWith('price_modal_')) {
        await interaction.deferReply({ ephemeral: true });
        if (!isAdmin(interaction.member)) {
          await respondEphemeral(interaction, { content: '管理者のみ操作できます。\nAdmins only.', ephemeral: true });
          return;
        }
        const requestId = Number(interaction.customId.replace('price_modal_', ''));
        const requests = loadRequests();
        const request = requests.find((r) => r.id === requestId);
        if (!request) {
          await respondEphemeral(interaction, { content: '依頼が見つかりません。\nRequest not found.', ephemeral: true });
          return;
        }

        request.priceText = interaction.fields.getTextInputValue('price_text').trim();
        request.paymentText = interaction.fields.getTextInputValue('payment_text').trim();
        request.status = 'priced';
        request.updatedAt = nowText();
        saveRequests(requests);

        const user = await client.users.fetch(request.userId);
        const sent = await safeDM(user, {
          embeds: [createRequesterDmEmbed(
            request,
            '料金とお支払い案内 / Price & Payment Instructions',
            `料金 / Price: ${request.priceText}\n\n支払い方法・案内 / Payment instructions:\n${request.paymentText}\n\nお支払い後は、管理者が確認できしだい支払い完了のご連絡をお送りします。しばらくお待ちください。\nAfter your payment, we will notify you once the administrator has confirmed it. Please allow some time for processing.`
          )],
        });

        await refreshAdminMessage(client, requestId);
        await updateQueueBoardMessage(client, interaction.guildId);
        await respondEphemeral(interaction, {
          content: sent ? '依頼者へ料金案内をDMしました。\nPrice information has been sent by DM.' : 'DB更新は完了しましたが、依頼者へDM送信できませんでした。\nThe database was updated, but the DM could not be sent.',
          ephemeral: true,
        });
        return;
      }

      if (interaction.customId.startsWith('note_modal_')) {
        await interaction.deferReply({ ephemeral: true });
        if (!isAdmin(interaction.member)) {
          await respondEphemeral(interaction, { content: '管理者のみ操作できます。\nAdmins only.', ephemeral: true });
          return;
        }
        const requestId = Number(interaction.customId.replace('note_modal_', ''));
        const requests = loadRequests();
        const request = requests.find((r) => r.id === requestId);
        if (!request) {
          await respondEphemeral(interaction, { content: '依頼が見つかりません。\nRequest not found.', ephemeral: true });
          return;
        }
        request.note = interaction.fields.getTextInputValue('note_text').trim();
        request.updatedAt = nowText();
        saveRequests(requests);
        await refreshAdminMessage(client, requestId);
        await respondEphemeral(interaction, { content: '管理メモを保存しました。\nAdmin note saved.', ephemeral: true });
        return;
      }

      if (interaction.customId === 'queue_add_modal') {
        await interaction.deferReply({ ephemeral: true });
        if (!isAdmin(interaction.member)) {
          await respondEphemeral(interaction, { content: '管理者のみ使えます。\nAdmins only.', ephemeral: true });
          return;
        }
        const requestId = Number(interaction.fields.getTextInputValue('queue_request_id').trim());
        const requests = ensureQueueOrders(loadRequests());
        const request = requests.find((r) => r.id === requestId);
        if (!request) {
          await respondEphemeral(interaction, { content: 'その依頼番号は見つかりません。\nThat request ID could not be found.', ephemeral: true });
          return;
        }
        request.status = ['closed', 'declined'].includes(request.status) ? 'pending' : request.status;
        request.queueOrder = buildQueueOrders(requests).length + 1;
        request.updatedAt = nowText();
        normalizeQueueOrders(requests);
        saveRequests(requests);
        await updateQueueBoardMessage(client, interaction.guildId);
        await silentAcknowledge(interaction);
        return;
      }

      if (interaction.customId === 'queue_edit_modal') {
        await interaction.deferReply({ ephemeral: true });
        if (!isAdmin(interaction.member)) {
          await respondEphemeral(interaction, { content: '管理者のみ使えます。\nAdmins only.', ephemeral: true });
          return;
        }
        const from = Number(interaction.fields.getTextInputValue('from_number').trim());
        const to = Number(interaction.fields.getTextInputValue('to_number').trim());
        const requests = ensureQueueOrders(loadRequests());
        const active = buildQueueOrders(requests);
        if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < 1 || from > active.length || to > active.length) {
          await respondEphemeral(interaction, { content: '番号が正しくありません。\nThe queue number is invalid.', ephemeral: true });
          return;
        }
        const [moved] = active.splice(from - 1, 1);
        active.splice(to - 1, 0, moved);
        active.forEach((request, index) => {
          request.queueOrder = index + 1;
          request.updatedAt = nowText();
        });
        saveRequests(requests);
        await updateQueueBoardMessage(client, interaction.guildId);
        await silentAcknowledge(interaction);
        return;
      }

      if (interaction.customId === 'queue_done_modal') {
        await interaction.deferReply({ ephemeral: true });
        if (!isAdmin(interaction.member)) {
          await respondEphemeral(interaction, { content: '管理者のみ使えます。\nAdmins only.', ephemeral: true });
          return;
        }
        const number = Number(interaction.fields.getTextInputValue('done_number').trim());
        const requests = ensureQueueOrders(loadRequests());
        const active = buildQueueOrders(requests);
        if (!Number.isInteger(number) || number < 1 || number > active.length) {
          await respondEphemeral(interaction, { content: '番号が正しくありません。\nThe queue number is invalid.', ephemeral: true });
          return;
        }
        const target = active[number - 1];
        const request = requests.find(r => r.id === target.id);
        request.status = 'closed';
        request.updatedAt = nowText();
        normalizeQueueOrders(requests);
        saveRequests(requests);
        await refreshAdminMessage(client, request.id);
        await updateQueueBoardMessage(client, interaction.guildId);
        await silentAcknowledge(interaction);
        return;
      }
    }
  } catch (error) {
    console.error('interactionCreate error:', error);
    try {
      if (interaction.isRepliable()) {
        await respondEphemeral(interaction, { content: 'エラーが発生しました。\nAn error occurred.', ephemeral: true });
      }
    } catch (replyError) {
      console.error('Error reply failed:', replyError);
    }
  }
});

const startupProblems = validateStartupConfig();
if (startupProblems.length > 0) {
  console.error('Bot startup aborted due to configuration problems:');
  for (const problem of startupProblems) console.error(`- ${problem}`);
  process.exit(1);
}

client.login(TOKEN).catch((error) => {
  console.error('Login failed:', error);
  process.exit(1);
});
