'use strict';

const ServerResponse = invoke('GameServer/Network/Response');

// `c4-chat <selfId> <page>`: the lore subpages imported from the C4 datapack.
// Page 0 returns to the NPC's greeting, which is why it goes through NpcTalk
// again instead of re-sending a cached page.
module.exports = function c4Chat(session, parts) {
    const talk = session.activeNpcTalk;
    if (!talk || Number(parts[1]) !== Number(talk.selfId)
        || !invoke('GameServer/World/C4NpcDialogueService').chat(session, talk, parts[2])) {
        session.dataSendToMe(ServerResponse.actionFailed());
    }
};
