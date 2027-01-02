export const ADDRESS = 'dsh-resource://file/session/';

export async function api(body) {
	const response = await fetch(new URL('tsqx/api', document.baseURI), {
		method: 'POST',
		credentials: 'same-origin',
		headers: { 'content-type': 'application/json', 'x-dsh-tsqx': '1' },
		body: JSON.stringify(body),
	});
	const data = await response.json().catch(() => ({ error: `HTTP ${response.status}` }));
	return { ...data, status: response.status };
}

export function fileFromAddress(address, sessionId) {
	if (!address?.startsWith(ADDRESS)) return '';
	try {
		const [owner, ...parts] = address.slice(ADDRESS.length).split(/[?#]/)[0].split('/');
		if (sessionId && decodeURIComponent(owner) !== sessionId) return '';
		if (new URL(address).searchParams.has('host')) return '';
		return parts.map(decodeURIComponent).join('/');
	} catch {
		return '';
	}
}
