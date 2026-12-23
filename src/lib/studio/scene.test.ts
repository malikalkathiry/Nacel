import { describe, expect, it } from 'vitest';
import { createPhotoScene, validateStudioScene } from './scene.js';

describe('createPhotoScene', () => {
	const fileId = '4f0f8c0e-6a3b-4a53-9a0e-3c6a2b8f1d11';

	it('membuat scene valid dengan satu layer gambar di tengah kanvas', () => {
		const scene = createPhotoScene(fileId);
		expect(validateStudioScene(scene).ok).toBe(true);
		expect(scene.layers).toHaveLength(1);
		const [layer] = scene.layers;
		expect(layer).toMatchObject({ type: 'image', fileId, fit: 'contain' });
		expect(layer.x * 2 + layer.width).toBe(scene.width);
		expect(layer.y * 2 + layer.height).toBe(scene.height);
	});

	it('memberi id layer baru tiap kali dipanggil', () => {
		expect(createPhotoScene(fileId).layers[0].id).not.toBe(createPhotoScene(fileId).layers[0].id);
	});
});
