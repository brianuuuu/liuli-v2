from datetime import datetime

from pydantic import BaseModel, ConfigDict, field_validator


class StockBase(BaseModel):
    symbol: str | None = None
    stock_code: str
    stock_name: str
    name_pinyin: str | None = None
    name_abbr: str | None = None
    market: str | None = None
    exchange: str | None = None
    status: str = "active"


class StockImportItem(BaseModel):
    symbol: str | None = None
    stock_code: str
    stock_name: str
    name_pinyin: str | None = None
    name_abbr: str | None = None
    market: str | None = None
    exchange: str | None = None


class StockUpdate(BaseModel):
    symbol: str | None = None
    stock_code: str | None = None
    stock_name: str | None = None
    name_pinyin: str | None = None
    name_abbr: str | None = None
    market: str | None = None
    exchange: str | None = None
    status: str | None = None

    @field_validator("stock_code", "status")
    @classmethod
    def require_value(cls, value: str | None) -> str:
        if value is None:
            raise ValueError("不能为 null")
        return value


class StockRead(StockBase):
    id: int
    created_at: datetime
    updated_at: datetime

    model_config = ConfigDict(from_attributes=True)
