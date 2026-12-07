'use strict';

const ServerResponse = invoke('GameServer/Network/Response');

// The C4 "See the Lord and get the tax rate information" link a town NPC shows:
// the castle that holds its territory, the clan that owns it and today's rate.
module.exports = function c4TerritoryStatus(session, parts) {
    const talk = session.activeNpcTalk;
    if (!talk || !invoke('GameServer/World/C4NpcDialogueService').territoryStatus(session, talk)) {
        session.dataSendToMe(ServerResponse.actionFailed());
    }
};
