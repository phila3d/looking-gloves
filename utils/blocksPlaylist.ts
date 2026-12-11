import { BlocksClient } from '@lookingglass/blocks.js';

export interface BlocksPlaylistSummary {
  id: number;
  title: string;
  permalink: string;
}

/** Fetch the signed-in user's Blocks playlists for the Event Setup dropdown */
export async function fetchUserPlaylists(
  blocksClient: BlocksClient
): Promise<BlocksPlaylistSummary[]> {
  const res = await blocksClient.request<{
    me?: { playlists?: { nodes?: BlocksPlaylistSummary[] } };
  }>({
    document: `query MyPlaylists {
      me {
        playlists(first: 50) {
          nodes {
            id
            title
            permalink
          }
        }
      }
    }`,
  });

  return res?.me?.playlists?.nodes ?? [];
}

/** Add a newly uploaded hologram to the active Event / Looking Glass Go playlist */
export async function addHologramToPlaylist(
  blocksClient: BlocksClient,
  playlistId: number,
  hologramId: number,
  position?: number
): Promise<{ id: number; playlistId: number; hologramId: number }> {
  const res = await blocksClient.request<{
    createPlaylistItem: { id: number; playlistId: number; hologramId: number };
  }>({
    document: `mutation AddHologramToPlaylist(
      $playlistId: Int!
      $hologramId: Int!
      $position: Int
    ) {
      createPlaylistItem(
        playlistId: $playlistId
        hologramId: $hologramId
        position: $position
      ) {
        id
        playlistId
        hologramId
      }
    }`,
    variables: {
      playlistId,
      hologramId,
      ...(position !== undefined ? { position } : {}),
    },
  });

  return res.createPlaylistItem;
}