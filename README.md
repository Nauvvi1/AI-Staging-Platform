# AI Staging OpenAI Prototype

Минимальный прототип для проверки качества OpenAI image edit под проект:

- загрузка фото;
- выбор направления: Virtual / Plant / Exterior Staging;
- выбор стиля;
- простой prompt пользователя;
- внутренний prompt enhancer;
- генерация результата через OpenAI Images API.

## Модель

По умолчанию используется:

```env
OPENAI_IMAGE_MODEL=gpt-image-2
```

Для дешевых тестов можно поставить:

```env
OPENAI_IMAGE_MODEL=gpt-image-1-mini
```

## Запуск

```bash
npm install
cp .env.example .env
# вставь свой OPENAI_API_KEY в .env
npm start
```

Открыть:

```text
http://localhost:3000
```

## Что тестировать

1. Загрузи фото комнаты / участка / дома.
2. Выбери категорию.
3. Выбери стиль.
4. Напиши простой запрос: `сделай красиво и современно`.
5. Сначала тестируй `low`, потом сравни с `medium`.

## Важно по цене

На экране показывается примерная стоимость output-изображения для 1024x1024.
Для image edit итоговая цена будет выше, потому что дополнительно считаются input image tokens и text tokens.
Точную стоимость смотри в OpenAI dashboard usage.
